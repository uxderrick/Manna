import { resolveChurchAsset } from "./church-assets"
import { getSpeakerPortraitUrl, SPEAKER_LOGO_MARK } from "./speaker-portrait"
import {
  renderSlideFrame,
  videoFor,
  type BroadcastPayload,
} from "./broadcast-frame"
import { drawVideoCover } from "./looping-video"
import { renderVerse } from "./verse-renderer"
import type { PreparedFrame } from "./prepared-slides"

function waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => {})
    return Promise.reject(signal.reason)
  }
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort))
  })
}
function image(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const cleanup = () => {
      img.onload = null
      img.onerror = null
      signal.removeEventListener("abort", abort)
    }
    const abort = () => {
      cleanup()
      img.removeAttribute("src")
      reject(signal.reason)
    }
    img.onload = () => {
      cleanup()
      if (img.naturalWidth) resolve(img)
      else reject(new Error("The slide image has no readable pixels."))
    }
    img.onerror = () => {
      cleanup()
      reject(
        new Error(
          "A slide image could not load. Check the image and try again."
        )
      )
    }
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener("abort", abort, { once: true })
    img.crossOrigin = "anonymous"
    img.src = resolveChurchAsset(url)
  })
}
// A pending seek can temporarily drop a live decoder to HAVE_METADATA.
function canReuseVideo(video: HTMLVideoElement) {
  return video.readyState >= 2 || (video.readyState === 1 && video.seeking)
}

function loadVideo(
  url: string,
  signal: AbortSignal,
  optional: boolean
): Promise<HTMLVideoElement | null> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video")
    video.muted = true
    video.loop = true
    video.playsInline = true
    video.preload = "auto"
    video.crossOrigin = "anonymous"
    const cleanup = () => {
      clearTimeout(timer)
      video.onloadeddata = null
      video.onerror = null
      signal.removeEventListener("abort", abort)
    }
    const stop = () => {
      video.pause()
      video.removeAttribute("src")
      video.load()
    }
    const abort = () => {
      cleanup()
      stop()
      reject(signal.reason)
    }
    const fail = (message: string) => {
      cleanup()
      stop()
      if (optional) resolve(null)
      else reject(new Error(message))
    }
    // A decorative loop must not hold the verse until the slide timeout.
    const timer = optional ? setTimeout(() => fail("Video stalled"), 500) : undefined
    video.onloadeddata = () => {
      if (!video.videoWidth || !video.videoHeight) return fail("The file has no playable video.")
      cleanup()
      resolve(video)
    }
    video.onerror = () => fail("The video could not load. Try an H.264 MP4 file.")
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener("abort", abort, { once: true })
    video.src = resolveChurchAsset(url)
    video.load()
  })
}

export async function prepareFrame(
  data: BroadcastPayload,
  parentSignal: AbortSignal,
  liveVideo: (url: string) => HTMLVideoElement | null = () => null,
  report: (phase: string, elapsedMs: number) => void = () => {}
): Promise<PreparedFrame> {
  const started = performance.now()
  const timed = async <T>(phase: string, promise: Promise<T>): Promise<T> => {
    const start = performance.now()
    try { return await promise }
    finally { report(phase, performance.now() - start) }
  }
  const { width, height } = data.theme.resolution
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width * height > 33_177_600
  )
    throw new Error("The slide resolution is unsupported.")
  parentSignal.throwIfAborted()
  const controller = new AbortController()
  const abort = () => controller.abort(parentSignal.reason)
  if (parentSignal.aborted) abort()
  else parentSignal.addEventListener("abort", abort, { once: true })
  const signal = controller.signal
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d")
  if (!ctx) {
    parentSignal.removeEventListener("abort", abort)
    throw new Error("The projector could not prepare a slide canvas.")
  }
  const images = new Map<string, HTMLImageElement>()
  const urls = new Set<string>()
  if (data.fullscreenImage && !data.fullscreenImage.mediaType) {
    urls.add(data.fullscreenImage.url)
    const portrait = getSpeakerPortraitUrl(data.fullscreenImage)
    if (portrait) {
      urls.add(portrait)
      urls.add(SPEAKER_LOGO_MARK)
    }
  } else if (data.blankLogo && !data.blankVideoUrl)
    urls.add(data.blankLogoUrl || "/manna-logo.png")
  else if (!data.fullscreenImage && !data.notes && !data.blankLogo) {
    if (
      data.theme.background.type === "image" &&
      data.theme.background.image?.url
    )
      urls.add(data.theme.background.image.url)
    if (data.theme.logo?.url) urls.add(data.theme.logo.url)
  }
  const url = videoFor(data)
  const optionalVideo = !!data.verse && !data.fullscreenImage && !data.blankLogo
  let video: HTMLVideoElement | null = null,
    owned = false
  const frame: PreparedFrame = {
    canvas,
    video: null,
    videoUrl: url,
    ownedVideo: false,
    draw(context) {
      context.drawImage(canvas, 0, 0, width, height)
    },
    dispose() {
      if (frame.ownedVideo && frame.video) {
        frame.video.pause()
        frame.video.removeAttribute("src")
        frame.video.load()
      }
      canvas.width = 0
      canvas.height = 0
      overlay?.remove()
      if (overlay) {
        overlay.width = 0
        overlay.height = 0
      }
    },
  }
  let overlay: HTMLCanvasElement | null = null
  try {
    const sample =
      [
        data.verse?.reference,
        ...(data.verse?.segments.map((segment) => segment.text) ?? []),
        data.fullscreenImage?.textOverlay?.title,
        data.fullscreenImage?.textOverlay?.body,
        data.notes?.title,
        ...(data.notes?.bullets.map((bullet) => bullet.markdown) ?? []),
      ]
        .filter(Boolean)
        .join(" ") || "Manna"
    const fonts = [data.theme.verseText, data.theme.reference].map((text) =>
      document.fonts.load(
        `${text.fontWeight} ${text.fontSize}px "${text.fontFamily}"`,
        sample
      )
    )
    if (data.fullscreenImage?.textOverlay) {
      for (const weight of [400, 600, 700])
        fonts.push(
          document.fonts.load(`${weight} 32px "Inter Variable"`, sample)
        )
    }
    if (data.notes) {
      const family = data.theme.verseText.fontFamily
      fonts.push(
        document.fonts.load(`700 32px "${family}"`, sample),
        document.fonts.load(`italic 400 32px "${family}"`, sample)
      )
      fonts.push(
        document.fonts.load(
          `600 32px "${data.theme.reference.fontFamily}"`,
          sample
        )
      )
    }
    await Promise.all([
      timed("fonts", waitFor(Promise.all(fonts), signal)),
      ...[...urls]
        .filter(Boolean)
        .map(async (url) => images.set(url, await timed("image", image(url, signal)))),
      (async () => {
        if (!url) return
        video = liveVideo(url)
        if (!video || !canReuseVideo(video)) {
          video = await timed("video", loadVideo(url, signal, optionalVideo))
          owned = !!video
          if (video && signal.aborted) {
            video.pause()
            video.removeAttribute("src")
            video.load()
            throw signal.reason
          }
        }
        frame.video = video
        frame.ownedVideo = owned
      })(),
    ])
    if (signal.aborted) throw signal.reason
    // The live loop may have been replaced while fonts or images were loading.
    if (url && video && !owned && !canReuseVideo(video)) {
      video = await timed("video", loadVideo(url, signal, optionalVideo))
      frame.video = video
      frame.ownedVideo = !!video
    }
    const renderStarted = performance.now()
    renderSlideFrame(ctx, data, width, height, images, video)
    if (url) {
      if (!data.fullscreenImage && !data.blankLogo && data.verse) {
        overlay = document.createElement("canvas")
        overlay.width = width
        overlay.height = height
        const textContext = overlay.getContext("2d")
        if (!textContext)
          throw new Error("The projector could not prepare the text layer.")
        renderVerse(
          textContext,
          {
            ...data.theme,
            background: { ...data.theme.background, type: "transparent" },
          },
          data.verse,
          { imageCache: images }
        )
      }
      const dimming =
        !data.fullscreenImage && !data.blankLogo
          ? (data.theme.background.video?.dimming ?? 0.25)
          : 0
      frame.draw = (context, activeVideo) => {
        if (!drawVideoCover(context, activeVideo, width, height)) {
          context.drawImage(canvas, 0, 0)
          return
        }
        if (dimming) {
          context.fillStyle = `rgba(0,0,0,${dimming})`
          context.fillRect(0, 0, width, height)
        }
        if (overlay) context.drawImage(overlay, 0, 0)
      }
    }
    report("render", performance.now() - renderStarted)
    return frame
  } catch (error) {
    controller.abort(error)
    frame.dispose()
    throw error
  } finally {
    report("total", performance.now() - started)
    parentSignal.removeEventListener("abort", abort)
  }
}
