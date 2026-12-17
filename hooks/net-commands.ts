// The Network scene's commands: /themes net off|light|full sets how it tests
// the line (`net.test` in .themes-settings.json, src/SETTINGS.md), /themes net
// test runs one test now, and /themes net alone says where it stands. The
// test itself and its budget are in hooks/net.ts.

import type { EngineInterface } from "claude-code"

import { DAY_MOST_BYTES, NET_FILE, NET_MODES, TEST_EVERY_MS, TEST_MOST_BYTES, bytesText, clockText, dayOf, historyOf, mbpsText, modeOf, msText, nextTestAt, testNow } from "./net"
import type { NetMode, NetTest } from "./net"
import { getter, saveSettings, sharedFiles, state } from "./runtime"

export const NET_SCENE = "network"

const netSettings = (): Readonly<Record<string, unknown>> => (typeof state.raw.net === "object" && state.raw.net !== null && !Array.isArray(state.raw.net) ? (state.raw.net as Record<string, unknown>) : {})

const MODE_WORDS: Readonly<Record<NetMode, string>> = {
  off: "Tests off: the Network scene runs no test of its own and shows only the timing of the fetches the other live scenes make anyway.",
  light: `Light tests: while the Network scene is on show, a few round trips and a 1 MB download at most every ${TEST_EVERY_MS / 60_000} minutes, stepped up only on a fast line and never past ${TEST_MOST_BYTES / 1e6} MB a test. No upload.`,
  full: `Full tests: as light, with an upload too, download and upload sharing the ${TEST_MOST_BYTES / 1e6} MB a test.`,
}

// A test in one line: its numbers, or what went wrong.
export function testLine(test: NetTest): string {
  if (test.offline === true) return `no answer from the test endpoint at ${clockText(test.at)}: the line looks offline`
  const parts = [
    test.downMbps === undefined ? undefined : `${mbpsText(test.downMbps)} Mbps down`,
    test.upMbps === undefined ? undefined : `${mbpsText(test.upMbps)} Mbps up`,
    test.latencyMs === undefined ? undefined : `${msText(test.latencyMs)} latency${test.jitterMs === undefined ? "" : ` (± ${msText(test.jitterMs)} jitter)`}`,
  ].filter((part): part is string => part !== undefined)
  return `${parts.length === 0 ? "nothing measured" : parts.join(", ")}, ${bytesText(test.bytes)} at ${clockText(test.at)}${test.failed === undefined ? "" : `; ${test.failed}`}${test.note === undefined ? "" : `; ${test.note}`}`
}

export async function netCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const [word] = words
  const mode = modeOf(netSettings())
  const files = sharedFiles($)
  const now = await $.clock.now()
  if (word === undefined) {
    const history = historyOf(await files.read(NET_FILE).catch(() => undefined))
    const last = history.tests[history.tests.length - 1]
    const day = dayOf(history, now)
    const next = mode === "off" ? "" : state.applied === NET_SCENE ? ` Next test at ${clockText(Math.max(now, nextTestAt(history)))}.` : " Tests run only while the Network scene is on show."
    return (
      `${MODE_WORDS[mode]}${next} Last test: ${last === undefined ? "none yet" : testLine(last)}. Today: ${bytesText(day.bytes)} in ${day.tests} test${day.tests === 1 ? "" : "s"}, at most ${DAY_MOST_BYTES / 1e6} MB a day. ` +
      `Say /themes net <off|light|full>, /themes net test for one now, or /themes ${NET_SCENE} to show the scene.`
    )
  }
  const chosen = NET_MODES.find(each => each === word)
  if (chosen !== undefined) {
    await saveSettings($, { feeds: { net: { test: chosen } } })
    return `${MODE_WORDS[chosen]}${state.applied === NET_SCENE ? "" : ` /themes ${NET_SCENE} shows the scene.`}`
  }
  if (word === "test") {
    // The person's own ask runs now, whatever the schedule says, within the
    // same bytes; it waits for one already running, and uploads only under full.
    const result = await testNow(getter($), files, { now, mode, by: "asked" })
    if (result.busy === true) return "A test is running in another chat; its result shows in a moment."
    // The scene on show reads the history again at its next tick.
    if (state.applied === NET_SCENE) state.nextPoll = 0
    const day = dayOf(result.history, now)
    return `${result.test === undefined ? "No test ran." : `Tested: ${testLine(result.test)}.`} Today: ${bytesText(day.bytes)} in ${day.tests} test${day.tests === 1 ? "" : "s"}.${mode === "full" ? "" : " No upload: /themes net full adds one."}`
  }
  return `Say /themes net <off|light|full> to set how the Network scene tests the line, /themes net test for one test now, or /themes net for where it stands.`
}
