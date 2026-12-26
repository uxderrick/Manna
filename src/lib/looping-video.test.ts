import { beforeEach, expect, it, vi } from "vitest"
import { startLoopingVideo, drawVideoCover } from "./looping-video"

class FakeVideo extends EventTarget {
  muted = false
  loop = false
  playsInline = false
  preload = ""
  src = ""
  readyState = 2
  videoWidth = 1920
  videoHeight = 1080
  play = vi.fn().mockResolvedValue(undefined)
  pause = vi.fn()
  load = vi.fn()
  removeAttribute = vi.fn()
  frame: FrameRequestCallback | null = null
  requestVideoFrameCallback = vi.fn((callback: FrameRequestCallback) => {
    this.frame = callback
    return 9
  })
  cancelVideoFrameCallback = vi.fn()
}
let video: FakeVideo
let fallbackTick: FrameRequestCallback | undefined
beforeEach(() => {
  video = new FakeVideo()
  fallbackTick = undefined
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    fallbackTick = fn
    return 12
  })
  vi.stubGlobal("cancelAnimationFrame", vi.fn())
  vi.stubGlobal("document", { createElement: () => video })
})

it("plays silently, loops, and repaints on decoded frames without a React render", async () => {
  const paint = vi.fn()
  const loop = startLoopingVideo("/backgrounds/test.mp4", paint)
  await Promise.resolve()
  expect(video).toMatchObject({
    muted: true,
    loop: true,
    playsInline: true,
    src: "/backgrounds/test.mp4",
  })
  expect(video.play).toHaveBeenCalledOnce()
  video.frame?.(0)
  expect(paint).toHaveBeenCalled()
  loop.stop()
})

it("stops and releases its decoder and callbacks when blank is replaced", () => {
  const paint = vi.fn()
  const loop = startLoopingVideo("test.mp4", paint)
  loop.stop()
  paint.mockClear()
  video.frame?.(100)
  expect(paint).not.toHaveBeenCalled()
  expect(video.pause).toHaveBeenCalledOnce()
  expect(video.removeAttribute).toHaveBeenCalledWith("src")
  expect(video.cancelVideoFrameCallback).toHaveBeenCalled()
})

it("reports a failed video once so the caller can keep the still-image fallback", async () => {
  const failed = vi.fn()
  const loop = startLoopingVideo("bad.mp4", vi.fn(), failed)
  video.dispatchEvent(new Event("error"))
  video.dispatchEvent(new Event("error"))
  await Promise.resolve()
  expect(failed).toHaveBeenCalledOnce()
  loop.stop()
})

it("draws a ready frame with cover cropping and skips unavailable frames", () => {
  const drawImage = vi.fn()
  const ctx = { drawImage } as unknown as CanvasRenderingContext2D
  expect(
    drawVideoCover(ctx, video as unknown as HTMLVideoElement, 100, 100)
  ).toBe(true)
  expect(drawImage).toHaveBeenCalledWith(
    video,
    expect.closeTo(-38.8889, 3),
    0,
    expect.closeTo(177.7778, 3),
    100
  )
  video.readyState = 0
  expect(
    drawVideoCover(ctx, video as unknown as HTMLVideoElement, 100, 100)
  ).toBe(false)
})

it("uses animation frames only when decoded-frame callbacks are unavailable and cancels them", () => {
  Object.assign(video, { requestVideoFrameCallback: undefined, currentTime: 1 })
  let tick!: FrameRequestCallback
  const cancel = vi.fn()
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    tick = fn
    return 12
  })
  vi.stubGlobal("cancelAnimationFrame", cancel)
  const paint = vi.fn()
  const loop = startLoopingVideo("test.mp4", paint)
  tick(0)
  tick(16)
  expect(paint).toHaveBeenCalledOnce()
  loop.stop()
  expect(cancel).toHaveBeenCalledWith(12)
})

it("does not report a play rejection after the caller has stopped playback", async () => {
  video.play.mockRejectedValueOnce(new Error("aborted"))
  const failed = vi.fn()
  const loop = startLoopingVideo("test.mp4", vi.fn(), failed)
  loop.stop()
  await Promise.resolve()
  expect(failed).not.toHaveBeenCalled()
})

it("releases the validation decoder after a playable file is accepted", async () => {
  const { validateVideo } = await import("./looping-video")
  const checking = validateVideo("valid.mp4")
  const element = video as unknown as HTMLVideoElement
  element.onloadeddata?.call(element, new Event("loadeddata"))
  await expect(checking).resolves.toBeUndefined()
  expect(video.removeAttribute).toHaveBeenCalledWith("src")
})

it("times out an unreadable video and releases its validation decoder", async () => {
  const { validateVideo } = await import("./looping-video")
  vi.useFakeTimers()
  try {
    const checking = expect(validateVideo("unreadable.mp4")).rejects.toThrow(
      "could not load"
    )
    await vi.advanceTimersByTimeAsync(10000)
    await checking
    expect(video.removeAttribute).toHaveBeenCalledWith("src")
  } finally {
    vi.useRealTimers()
  }
})

it("redraws when WebKit exposes decoded-frame callbacks but does not deliver them", () => {
  const paint = vi.fn()
  const loop = startLoopingVideo("test.mp4", paint)
  expect(fallbackTick).toBeTypeOf("function")
  fallbackTick?.(performance.now() + 150)
  expect(paint).toHaveBeenCalledOnce()
  loop.stop()
})

it("adopts the decoded Preview video without resetting its source or loading it again", () => {
  video.src = "prepared.mp4"
  const loop = startLoopingVideo("prepared.mp4", vi.fn(), undefined, video as unknown as HTMLVideoElement)
  expect(loop.video).toBe(video)
  expect(video.load).not.toHaveBeenCalled()
  expect(video.play).toHaveBeenCalledOnce()
  loop.stop()
})

it.each([true, false])("advances muted frames after autoplay denial (prepared=%s)", async (prepared) => {
  const media = Object.assign(video, {
    duration: 2, currentTime: 0, seeking: false, seekable: { length: 1 },
    readyState: prepared ? 4 : 0,
  })
  video.play.mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"))
  const paint = vi.fn(), failed = vi.fn()
  const loop = startLoopingVideo("silent.mp4", paint, failed,
    prepared ? media as unknown as HTMLVideoElement : undefined)
  await Promise.resolve()
  expect(failed).not.toHaveBeenCalled()
  if (!prepared) {
    media.readyState = 4
    media.dispatchEvent(new Event("loadeddata"))
  }
  const start = performance.now()
  fallbackTick?.(start + 500)
  expect(media.currentTime).toBeCloseTo(0.5, 1)
  media.seeking = true
  fallbackTick?.(start + 800)
  expect(media.currentTime).toBeCloseTo(0.5, 1)
  media.seeking = false
  media.dispatchEvent(new Event("seeked"))
  expect(paint).toHaveBeenCalledOnce()
  fallbackTick?.(start + 2250)
  expect(media.currentTime).toBeCloseTo(0.25, 1)
  loop.stop()
  media.dispatchEvent(new Event("seeked"))
  fallbackTick?.(start + 3000)
  expect(paint).toHaveBeenCalledOnce()
  expect(media.currentTime).toBeCloseTo(0.25, 1)
})

it.each(["NotSupportedError", "NotAllowedError"])("keeps the still fallback for unseekable media (%s)", async name => {
  Object.assign(video, { duration: 2, seekable: { length: 0 } })
  video.play.mockRejectedValueOnce(new DOMException("blocked", name))
  const failed = vi.fn()
  startLoopingVideo("bad.mp4", vi.fn(), failed)
  await Promise.resolve()
  expect(failed).toHaveBeenCalledOnce()
})

it("releases a blocked video if a frame seek stalls", async () => {
  const media = Object.assign(video, { duration: 2, seekable: { length: 1 }, seeking: false })
  video.play.mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"))
  const failed = vi.fn()
  startLoopingVideo("stuck.mp4", vi.fn(), failed)
  await Promise.resolve()
  const start = performance.now()
  fallbackTick?.(start + 100)
  media.seeking = true
  fallbackTick?.(start + 1200)
  expect(failed).toHaveBeenCalledOnce()
  expect(video.removeAttribute).toHaveBeenCalledWith("src")
})
