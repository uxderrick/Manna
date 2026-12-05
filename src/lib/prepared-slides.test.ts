import { expect, it, vi } from "vitest"
import { PreparedSlides, type PreparedFrame } from "./prepared-slides"
import { BUILTIN_THEMES } from "./builtin-themes"
const slide = (text: string) => ({
  theme: BUILTIN_THEMES[0],
  verse: { reference: text, segments: [{ text }] },
})
const frame = () =>
  ({ canvas: {}, dispose: vi.fn(), video: null }) as unknown as PreparedFrame
it("shares preparation and hands a prepared frame to live output without disposing it", async () => {
  const ready = frame(),
    build = vi.fn().mockResolvedValue(ready)
  const cache = new PreparedSlides(build)
  await Promise.all([cache.prepare(slide("a")), cache.prepare(slide("a"))])
  expect(build).toHaveBeenCalledTimes(1)
  expect(cache.take(slide("a"))).toBe(ready)
  cache.clear()
  expect(ready.dispose).not.toHaveBeenCalled()
})
it("bounds memory and disposes an evicted preparation even if it finishes late", async () => {
  let finish!: (value: PreparedFrame) => void
  const old = frame(),
    cache = new PreparedSlides((data) =>
      data.verse?.reference === "a"
        ? new Promise((resolve) => {
            finish = resolve
          })
        : Promise.resolve(frame())
    )
  const pending = cache.prepare(slide("a")).catch(() => null)
  await cache.prepare(slide("b"))
  await cache.prepare(slide("c"))
  finish(old)
  await pending
  expect(old.dispose).toHaveBeenCalledTimes(1)
  expect(cache.take(slide("a"))).toBeNull()
  cache.clear()
})
it("reports a deadline instead of leaving preparation pending forever", async () => {
  vi.useFakeTimers()
  const cache = new PreparedSlides(() => new Promise(() => {}), 20)
  const result = cache.prepare(slide("a"))
  const failure = expect(result).rejects.toThrow("too long")
  await vi.advanceTimersByTimeAsync(25)
  await failure
  cache.clear()
  vi.useRealTimers()
})
it("invalidates frames that borrowed a loop before its live decoder is released", async () => {
  const borrowed = frame(),
    owned = frame(),
    video = {} as HTMLVideoElement
  Object.assign(borrowed, { video, ownedVideo: false })
  Object.assign(owned, { video, ownedVideo: true })
  const cache = new PreparedSlides((data) =>
    Promise.resolve(data.verse?.reference === "a" ? borrowed : owned)
  )
  await cache.prepare(slide("a"))
  await cache.prepare(slide("b"))
  expect(cache.invalidateVideo(video)).toBe(true)
  expect(cache.take(slide("a"))).toBeNull()
  expect(borrowed.dispose).toHaveBeenCalledOnce()
  expect(cache.take(slide("b"))).toBe(owned)
  expect(owned.dispose).not.toHaveBeenCalled()
})

it("prewarms a detection without evicting the selected preview", async () => {
  const cache = new PreparedSlides(async () => frame())
  const selected = await cache.prepare(slide("selected"))
  await cache.prepare(slide("older"), true)
  const latest = await cache.prepare(slide("latest"), true)
  expect(cache.take(slide("older"))).toBeNull()
  expect(cache.take(slide("selected"))).toBe(selected)
  expect(cache.take(slide("latest"))).toBe(latest)
  cache.clear()
})
it("promotes a pending detection preparation instead of restarting it on selection", async () => {
  let finish!: (value: PreparedFrame) => void
  const ready = frame()
  const cache = new PreparedSlides(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  const warm = cache.prepare(slide("detected"), true)
  const selected = cache.prepare(slide("detected"))
  finish(ready)
  expect(await selected).toBe(await warm)
  expect(cache.take(slide("detected"))).toBe(ready)
  cache.clear()
})
