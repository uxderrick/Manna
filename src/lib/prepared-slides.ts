import { frameKey, type BroadcastPayload } from "./broadcast-frame"
export interface PreparedFrame {
  canvas: HTMLCanvasElement
  video: HTMLVideoElement | null
  videoUrl: string | null
  ownedVideo: boolean
  draw(ctx: CanvasRenderingContext2D, video: HTMLVideoElement | null): void
  dispose(): void
}
type Builder = (
  data: BroadcastPayload,
  signal: AbortSignal
) => Promise<PreparedFrame>
interface Entry {
  controller: AbortController
  promise: Promise<PreparedFrame>
  frame?: PreparedFrame
}

/** Two staged frames per output; a taken frame is owned by the live renderer. */
export class PreparedSlides {
  private entries = new Map<string, Entry>()
  private selectedKey = ""
  private build: Builder
  private timeout: number
  constructor(build: Builder, timeout = 12_000) {
    this.build = build
    this.timeout = timeout
  }
  prepare(data: BroadcastPayload, speculative = false): Promise<PreparedFrame> {
    const key = frameKey(data),
      existing = this.entries.get(key)
    if (!speculative) this.selectedKey = key
    if (existing) return existing.promise
    const controller = new AbortController()
    const entry = { controller } as Entry
    const aborted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => reject(controller.signal.reason),
        { once: true }
      )
    })
    const timer = setTimeout(
      () =>
        controller.abort(
          new Error("Slide preparation took too long. Try again.")
        ),
      this.timeout
    )
    const operation = this.build(data, controller.signal).then((frame) => {
      if (controller.signal.aborted) {
        frame.dispose()
        throw controller.signal.reason
      }
      entry.frame = frame
      return frame
    })
    entry.promise = Promise.race([operation, aborted])
      .catch((error) => {
        if (this.entries.get(key) === entry) this.entries.delete(key)
        throw error
      })
      .finally(() => clearTimeout(timer))
    this.entries.set(key, entry)
    while (this.entries.size > 2) {
      const obsolete = [...this.entries.keys()].find(entryKey => entryKey !== this.selectedKey && entryKey !== key)
      if (obsolete) this.remove(obsolete)
      else break
    }
    return entry.promise
  }
  take(data: BroadcastPayload): PreparedFrame | null {
    const key = frameKey(data),
      entry = this.entries.get(key)
    if (!entry?.frame) return null
    this.entries.delete(key)
    return entry.frame
  }
  private remove(key: string) {
    const entry = this.entries.get(key)
    this.entries.delete(key)
    entry?.controller.abort(new Error("Slide preparation was replaced."))
    entry?.frame?.dispose()
  }
  invalidateVideo(video: HTMLVideoElement): boolean {
    let removed = false
    for (const [key, entry] of this.entries) {
      if (entry.frame?.video === video && !entry.frame.ownedVideo) {
        this.remove(key)
        removed = true
      }
    }
    return removed
  }
  clear() {
    for (const key of this.entries.keys()) this.remove(key)
  }
}
