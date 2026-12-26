// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { prepareFrame } from "./prepare-frame"
import { BUILTIN_THEMES } from "./builtin-themes"
import type { BroadcastPayload } from "./broadcast-frame"
import { renderSlideFrame } from "./broadcast-frame"
import { renderVerse } from "./verse-renderer"
vi.mock("./church-assets", () => ({
  resolveChurchAsset: (url: string) => url,
  hasChurchAsset: () => false,
}))
vi.mock("./broadcast-frame", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./broadcast-frame")>()),
  renderSlideFrame: vi.fn(),
}))
vi.mock("./verse-renderer", () => ({ renderVerse: vi.fn() }))
let images: HTMLImageElement[], videos: HTMLVideoElement[]
let fontLoad: ReturnType<typeof vi.fn>
const data = (): BroadcastPayload => ({
  theme: structuredClone(BUILTIN_THEMES[0]),
  verse: { reference: "Psalm 1:1", segments: [{ text: "Blessed" }] },
})
const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}
beforeEach(() => {
  images = []
  videos = []
  fontLoad = vi.fn().mockResolvedValue([])
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load: fontLoad },
  })
  const NativeImage = window.Image
  vi.stubGlobal(
    "Image",
    class extends NativeImage {
      constructor() {
        super()
        images.push(this)
      }
    }
  )
  const create = document.createElement.bind(document)
  vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    const el = create(tag)
    if (tag === "video") videos.push(el as HTMLVideoElement)
    return el
  })
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    fillRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {})
  vi.mocked(renderSlideFrame).mockClear()
  vi.mocked(renderVerse).mockClear()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
it("renders only after the selected font and real image pixels finish loading", async () => {
  const slide = data()
  slide.theme.background = {
    ...slide.theme.background,
    type: "image",
    image: {
      url: "/image.jpg",
      fit: "cover",
      brightness: 1,
      tint: null,
      blur: 0,
    },
  }
  let fontReady!: (value: FontFace[]) => void
  fontLoad.mockImplementation(
    () =>
      new Promise((resolve) => {
        fontReady = resolve
      })
  )
  // Use one shared pending promise for the two font requests.
  const font = new Promise<FontFace[]>((resolve) => {
    fontReady = resolve
  })
  fontLoad.mockReturnValue(font)
  const ready = prepareFrame(slide, new AbortController().signal)
  Object.defineProperty(images[0], "naturalWidth", { value: 800 })
  images[0].dispatchEvent(new Event("load"))
  await flush()
  expect(renderSlideFrame).not.toHaveBeenCalled()
  fontReady([])
  const frame = await ready
  expect(renderSlideFrame).toHaveBeenCalledOnce()
  expect(frame.canvas.width).toBe(slide.theme.resolution.width)
  frame.dispose()
  expect(frame.canvas.width).toBe(0)
})
it("decodes a silent paused video and pre-renders a text layer before reporting ready", async () => {
  const slide = data()
  slide.theme.background = {
    ...slide.theme.background,
    type: "video",
    video: { url: "/loop.mp4", dimming: 0.25 },
  }
  const ready = prepareFrame(slide, new AbortController().signal)
  const video = videos[0]
  Object.defineProperties(video, {
    videoWidth: { value: 1920 },
    videoHeight: { value: 1080 },
    readyState: { value: 2 },
  })
  video.dispatchEvent(new Event("loadeddata"))
  const frame = await ready
  expect(video.muted).toBe(true)
  expect(video.play).not.toHaveBeenCalled()
  expect(frame.ownedVideo).toBe(true)
  expect(renderVerse).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      background: expect.objectContaining({ type: "transparent" }),
    }),
    slide.verse,
    expect.anything()
  )
  frame.dispose()
  expect(video.getAttribute("src")).toBeNull()
})
it("aborts sibling asset loads and releases a pending video after a font failure", async () => {
  const slide = data()
  slide.theme.background = {
    ...slide.theme.background,
    type: "video",
    video: { url: "/loop.mp4", dimming: 0.25 },
  }
  fontLoad.mockRejectedValue(new Error("Font unavailable"))
  await expect(
    prepareFrame(slide, new AbortController().signal)
  ).rejects.toThrow("Font unavailable")
  expect(videos[0].getAttribute("src")).toBeNull()
  expect(videos[0].onloadeddata).toBeNull()
  expect(renderSlideFrame).not.toHaveBeenCalled()
})
it("cancels a pending image when the selection is replaced", async () => {
  const slide = data()
  slide.fullscreenImage = { url: "/missing.jpg", label: "Image" }
  const controller = new AbortController()
  const ready = prepareFrame(slide, controller.signal)
  controller.abort(new Error("Replaced"))
  await expect(ready).rejects.toThrow("Replaced")
  expect(images[0].getAttribute("src")).toBeNull()
  expect(renderSlideFrame).not.toHaveBeenCalled()
})

it("loads fonts for the actual verse characters, including non-Latin text", async () => {
  const slide = data()
  slide.verse!.segments = [{ text: "Ἐν ἀρχῇ" }]
  const frame = await prepareFrame(slide, new AbortController().signal)
  expect(fontLoad).toHaveBeenCalledWith(
    expect.any(String),
    expect.stringContaining("Ἐν ἀρχῇ")
  )
  frame.dispose()
})

it("replaces a borrowed decoder if the live loop stops while fonts are loading", async () => {
  const slide = data()
  slide.theme.background = {
    ...slide.theme.background,
    type: "video",
    video: { url: "/loop.mp4", dimming: 0.25 },
  }
  let fontReady!: (faces: FontFace[]) => void
  const font = new Promise<FontFace[]>((resolve) => {
    fontReady = resolve
  })
  fontLoad.mockReturnValue(font)
  const live = document.createElement("video")
  let readyState = 2
  Object.defineProperty(live, "readyState", { get: () => readyState })
  const ready = prepareFrame(slide, new AbortController().signal, () => live)
  readyState = 0
  fontReady([])
  await flush()
  const replacement = videos.at(-1)!
  expect(replacement).not.toBe(live)
  Object.defineProperties(replacement, {
    videoWidth: { value: 1920 },
    videoHeight: { value: 1080 },
    readyState: { value: 2 },
  })
  replacement.dispatchEvent(new Event("loadeddata"))
  const frame = await ready
  expect(frame.video).toBe(replacement)
  expect(frame.ownedVideo).toBe(true)
  frame.dispose()
})

it("reports the asset wait separately from rendering for a cold slide", async () => {
  const slide = data()
  slide.verse!.timing = {
    trace_id: "cold:1",
    stream_id: 1,
    received_unix_ms: 0,
  }
  let finishFonts!: (fonts: FontFace[]) => void
  fontLoad.mockReturnValue(
    new Promise<FontFace[]>((resolve) => {
      finishFonts = resolve
    })
  )
  const report = vi.fn()
  const ready = prepareFrame(
    slide,
    new AbortController().signal,
    () => null,
    report
  )
  await flush()
  expect(report).not.toHaveBeenCalledWith("fonts", expect.any(Number))
  finishFonts([])
  const frame = await ready
  expect(report).toHaveBeenCalledWith("fonts", expect.any(Number))
  expect(report).toHaveBeenCalledWith("render", expect.any(Number))
  expect(report).toHaveBeenCalledWith("total", expect.any(Number))
  frame.dispose()
})

it.each(["error", "stall"])("keeps verse text ready on background video %s", async (failure) => {
  vi.useFakeTimers()
  try {
    const slide = data()
    slide.theme.background = {
      ...slide.theme.background,
      type: "video",
      video: { url: "/loop.mp4", dimming: 0.25 },
    }
    const ready = prepareFrame(slide, new AbortController().signal)
    if (failure === "error") videos[0].dispatchEvent(new Event("error"))
    vi.advanceTimersByTime(500)
    await flush()
    expect(videos[0].getAttribute("src")).toBeNull()
    const frame = await ready
    expect(frame.video).toBeNull()
    expect(renderSlideFrame).toHaveBeenCalledWith(
      expect.anything(), slide, expect.any(Number), expect.any(Number), expect.any(Map), null
    )
    frame.dispose()
  } finally {
    vi.useRealTimers()
  }
})

it("still rejects a failed full-screen video", async () => {
  const slide = data()
  slide.fullscreenImage = { url: "/broken.mp4", mediaType: "video", label: "Broken" }
  const ready = prepareFrame(slide, new AbortController().signal)
  videos[0].dispatchEvent(new Event("error"))
  await expect(ready).rejects.toThrow("video could not load")
})

it("keeps the live decoder when a verse arrives during a seek", async () => {
  const slide = data()
  slide.theme.background = {
    ...slide.theme.background,
    type: "video",
    video: { url: "/loop.mp4", dimming: 0.25 },
  }
  const live = document.createElement("video")
  Object.defineProperties(live, {
    readyState: { value: 1 },
    seeking: { value: true },
  })
  const frame = await prepareFrame(slide, new AbortController().signal, () => live)
  expect(frame.video).toBe(live)
  expect(frame.ownedVideo).toBe(false)
  frame.dispose()
  expect(live.pause).not.toHaveBeenCalled()
})
