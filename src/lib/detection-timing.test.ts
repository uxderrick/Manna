import { afterEach, expect, it, vi } from "vitest"
import { info } from "@tauri-apps/plugin-log"
import {
  markDetectionTiming,
  timingElapsed,
  type DetectionTiming,
} from "./detection-timing"
import { frameKey } from "./broadcast-frame"
import { BUILTIN_THEMES } from "./builtin-themes"
vi.mock("@tauri-apps/plugin-log", () => ({
  info: vi.fn().mockResolvedValue(undefined),
}))
const origin: DetectionTiming = {
  trace_id: "run:stream:transcript",
  stream_id: 0,
  received_unix_ms: 1000,
  detection_ms: 10,
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(info).mockClear()
})
it("separates operator wait, preparation wait, and output transport without mutating the trace", () => {
  let clock = 20
  vi.stubGlobal("performance", { timeOrigin: 1000, now: () => clock })
  const received = markDetectionTiming(origin, "frontend_received")!
  clock = 2020
  const selected = markDetectionTiming(received, "preview_selected")!
  clock = 2170
  const requested = markDetectionTiming(selected, "go_live_requested")!
  clock = 2270
  const committed = markDetectionTiming(requested, "go_live_committed")!
  clock = 2273
  const output = markDetectionTiming(committed, "output_received")!
  expect(output.trace_id).toBe(origin.trace_id)
  expect(origin.frontend_received).toBeUndefined()
  const records = vi
    .mocked(info)
    .mock.calls.map(([line]) =>
      JSON.parse(line.replace("[DETECTION-TIMING] ", ""))
    )
  expect(records[0].approximate_native_to_frontend_ms).toBe(10)
  expect(records[1].since_frontend_received_ms).toBe(2000)
  expect(records[2].since_preview_ms).toBe(150)
  expect(records[3].since_request_ms).toBe(100)
  expect(records[4].since_commit_ms).toBe(3)
})
it("leaves ordinary manual slides untraced and omits impossible cross-clock measurements", () => {
  vi.stubGlobal("performance", { timeOrigin: 0, now: () => 0 })
  expect(markDetectionTiming(undefined, "preview_selected")).toBeUndefined()
  expect(info).not.toHaveBeenCalled()
  markDetectionTiming(origin, "frontend_received")
  const record = JSON.parse(
    vi.mocked(info).mock.calls[0][0].replace("[DETECTION-TIMING] ", "")
  )
  expect(record.approximate_native_to_frontend_ms).toBeNull()
})
it("keeps a prepared frame reusable when timing metadata changes", () => {
  const verse = {
    reference: "John 1:1",
    segments: [{ text: "In the beginning" }],
  }
  const plain = { theme: BUILTIN_THEMES[0], verse }
  expect(frameKey({ ...plain, verse: { ...verse, timing: origin } })).toBe(
    frameKey(plain)
  )
  expect(
    frameKey({
      ...plain,
      verse: { ...verse, timing: { ...origin, go_live_committed: 9000 } },
    })
  ).toBe(frameKey(plain))
  expect(
    frameKey({ ...plain, verse: { ...verse, segments: [{ text: "Changed" }] } })
  ).not.toBe(frameKey(plain))
})

it("does not report a negative or unknown cross-window interval as zero", () => {
  expect(timingElapsed(20, 10)).toBeNull()
  expect(timingElapsed(undefined, 10)).toBeNull()
  expect(timingElapsed(NaN, 10)).toBeNull()
  expect(timingElapsed(10, 10)).toBe(0)
})
