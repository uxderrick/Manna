import { invoke } from "@tauri-apps/api/core"
import { expect, it, vi } from "vitest"
import { probeAudioLevel } from "./preflight-audio-probe"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))

it("tests the selected service input and gain and reports the opened device", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({
    deviceName: "MacBook",
    peakRms: 0.1,
  })
  const result = await probeAudioLevel("MacBook", 1.5)
  expect(invoke).toHaveBeenCalledWith("probe_audio_input", {
    deviceId: "MacBook",
    gain: 1.5,
  })
  expect(result.input).toEqual({ status: "pass", detail: "MacBook" })
  expect(result.sound.status).toBe("pass")
})

it("names the system default and warns about silence", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ deviceName: "USB", peakRms: 0 })
  const result = await probeAudioLevel(null, 1)
  expect(result.input).toEqual({ status: "pass", detail: "USB" })
  expect(result.sound.status).toBe("warning")
})

it("reports fallback when a selected microphone is disconnected", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({
    deviceName: "MacBook",
    peakRms: null,
  })
  const result = await probeAudioLevel("USB", 1)
  expect(result.input).toEqual({
    status: "warning",
    detail: "USB unavailable. Using MacBook.",
  })
  expect(result.sound.status).toBe("warning")
})

it("fails preflight if there is no usable input", async () => {
  vi.mocked(invoke).mockRejectedValueOnce("No input devices")
  const result = await probeAudioLevel(null, 1)
  expect(result.input.status).toBe("fail")
  expect(result.sound.status).toBe("warning")
})
