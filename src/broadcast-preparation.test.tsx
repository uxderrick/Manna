// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
const { handlers, emit, build } = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
  emit: vi.fn().mockResolvedValue(undefined),
  build: vi.fn(),
}))
vi.mock("@tauri-apps/api/event", () => ({
  emit,
  listen: vi.fn(
    async (name: string, callback: (event: { payload: unknown }) => void) => {
      handlers.set(name, callback)
      return () => handlers.delete(name)
    }
  ),
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(null),
}))
vi.mock("@tauri-apps/plugin-log", () => ({
  info: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "broadcast",
    emitTo: vi.fn().mockResolvedValue(undefined),
    listen: async (
      name: string,
      callback: (event: { payload: unknown }) => void
    ) => {
      handlers.set(name, callback)
      return () => handlers.delete(name)
    },
  }),
}))
vi.mock("@/lib/church-assets", () => ({
  initializeChurchAssets: vi.fn(),
  resolveChurchAsset: (url: string) => url,
  hasChurchAsset: () => false,
}))
vi.mock("@/components/broadcast/youtube-player", () => ({
  YouTubePlayer: ({ muted, volume }: { muted: boolean; volume: number }) => (
    <iframe
      title="YouTube live video"
      data-muted={String(muted)}
      data-volume={String(volume)}
    />
  ),
}))
vi.mock("@/lib/verse-renderer", () => ({ renderVerse: () => ({}) }))
vi.mock("@/lib/after-broadcast-paint", () => ({
  afterBroadcastPaint: () => () => {},
}))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  handlers.clear()
})
vi.mock("@/lib/prepare-frame", () => ({ prepareFrame: build }))
import type { PreparedFrame } from "@/lib/prepared-slides"
import type { BroadcastPayload } from "@/lib/broadcast-frame"
let root: ReturnType<typeof createRoot>
const pending = new Map<
  string,
  { resolve: (frame: PreparedFrame) => void; reject: (e: Error) => void }
>()
const payload = (reference: string): BroadcastPayload => ({
  theme: BUILTIN_THEMES[0],
  verse: { reference, segments: [{ text: reference }] },
})
function frame() {
  const canvas = document.createElement("canvas")
  canvas.width = 1920
  canvas.height = 1080
  return {
    canvas,
    video: null,
    videoUrl: null,
    ownedVideo: false,
    draw: vi.fn(),
    dispose: vi.fn(),
  }
}
async function event(name: string, value: unknown) {
  await act(async () => {
    handlers.get(name)!({ payload: value })
  })
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  emit.mockClear()
  build.mockReset()
  pending.clear()
  build.mockImplementation(
    (data: BroadcastPayload) =>
      new Promise((resolve, reject) =>
        pending.set(data.verse!.reference, { resolve, reject })
      )
  )
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load: () => Promise.resolve([]) },
  })
  const context = {
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    measureText: () => ({ width: 10 }),
    fillText: vi.fn(),
  }
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D
  )
  const { BroadcastCanvas } = await import("./broadcast-output")
  root = createRoot(document.createElement("div"))
  await act(async () => root.render(<BroadcastCanvas />))
})
afterEach(async () => {
  await act(async () => root.unmount())
})
it("renders Preview offscreen and takes its prepared frame without rebuilding", async () => {
  const a = frame(),
    b = frame()
  await event("broadcast:verse-update:main", payload("A"))
  await act(async () => pending.get("A")!.resolve(a))
  expect(a.draw).toHaveBeenCalled()
  a.draw.mockClear()
  await event("broadcast:prepare:main", { requestId: "b", data: payload("B") })
  await act(async () => pending.get("B")!.resolve(b))
  expect(b.draw).not.toHaveBeenCalled()
  expect(a.dispose).not.toHaveBeenCalled()
  expect(emit).toHaveBeenCalledWith("broadcast:prepared", {
    requestId: "b",
    outputId: "main",
    status: "ready",
  })
  const builds = build.mock.calls.length
  await event("broadcast:verse-update:main", payload("B"))
  expect(build).toHaveBeenCalledTimes(builds)
  expect(b.draw).toHaveBeenCalled()
  expect(a.dispose).toHaveBeenCalledOnce()
})
it("leaves live content alone on a failed asset and ignores an older late frame", async () => {
  const a = frame(),
    c = frame()
  await event("broadcast:verse-update:main", payload("A"))
  await act(async () => pending.get("A")!.resolve(a))
  await event("broadcast:verse-update:main", payload("Broken"))
  await act(async () =>
    pending.get("Broken")!.reject(new Error("Missing image"))
  )
  expect(a.dispose).not.toHaveBeenCalled()
  expect(emit).toHaveBeenCalledWith("broadcast:preparation-error", {
    outputId: "main",
    error: "Missing image",
  })
  await event("broadcast:verse-update:main", payload("B"))
  await event("broadcast:verse-update:main", payload("C"))
  await act(async () => pending.get("C")!.resolve(c))
  expect(c.draw).toHaveBeenCalled()
  await act(async () => pending.get("B")!.resolve(frame()))
  expect(c.dispose).not.toHaveBeenCalled()
})
it("does not let a late prepared frame override Hide", async () => {
  const a = frame()
  await event("broadcast:verse-update:main", payload("A"))
  await event("broadcast:verse-update:main", { ...payload("A"), hidden: true })
  await act(async () => pending.get("A")!.resolve(a))
  expect(a.draw).not.toHaveBeenCalled()
})

it("retries a failed background on the next verse with the same video URL", async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {})
  const videoUrl = "/loop.mp4"
  for (const reference of ["A", "B"]) {
    const slide = structuredClone(payload(reference))
    slide.theme.background = {
      ...slide.theme.background,
      type: "video",
      video: { url: videoUrl, dimming: 0.25 },
    }
    const video = document.createElement("video")
    const prepared = { ...frame(), video, videoUrl, ownedVideo: true }
    await event("broadcast:verse-update:main", slide)
    await act(async () => pending.get(reference)!.resolve(prepared))
    expect(prepared.draw).toHaveBeenCalledWith(expect.anything(), video)
    const borrowed = { ...frame(), video, videoUrl }
    const next = { ...slide, verse: payload("Next").verse }
    await event("broadcast:prewarm:main", { data: next })
    await act(async () => pending.get("Next")!.resolve(borrowed))
    video.dispatchEvent(new Event("error"))
    expect(borrowed.dispose).toHaveBeenCalledOnce()
    expect(emit).toHaveBeenCalledWith("broadcast:preparation-invalidated", { outputId: "main" })
    expect(prepared.draw).toHaveBeenLastCalledWith(expect.anything(), null)
  }
  expect(play).toHaveBeenCalledTimes(2)
})
