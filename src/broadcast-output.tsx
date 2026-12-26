import { markDetectionTiming, logDetectionTiming, timingElapsed } from "@/lib/detection-timing"
import { YouTubePlayer } from "@/components/broadcast/youtube-player"
import { initializeChurchAssets, resolveChurchAsset } from "@/lib/church-assets"
import { getSpeakerPortraitUrl, SPEAKER_LOGO_MARK } from "@/lib/speaker-portrait"
import { renderSlideFrame, videoFor, type BroadcastPayload } from "@/lib/broadcast-frame"
import { prepareFrame } from "@/lib/prepare-frame"
import { PreparedSlides, type PreparedFrame } from "@/lib/prepared-slides"
import { startLoopingVideo } from "@/lib/looping-video"
import { afterBroadcastPaint } from "@/lib/after-broadcast-paint"
import { info } from "@tauri-apps/plugin-log"
import { createRoot } from "react-dom/client"
import { useRef, useEffect, useCallback, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow"
import { listen, emit } from "@tauri-apps/api/event"
import { insetsToTransform, IDENTITY_INSETS, type CalibrationInsets } from "@/lib/projector-calibration"
import type { ImageSlide, BroadcastTheme } from "@/types/broadcast"
import type { NdiConfigEventPayload, NdiFrameRequest } from "@/types"

/** Convert Uint8Array/Uint8ClampedArray to base64 using Function.apply (avoids spread stack overflow) */
function uint8ToBase64(bytes: Uint8Array | Uint8ClampedArray): string {
  const CHUNK = 0x8000 // 32KB — safe for Function.apply
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(
      String.fromCharCode.apply(
        null,
        bytes.subarray(i, i + CHUNK) as unknown as number[],
      ),
    )
  }
  return btoa(parts.join(""))
}

/** Read output ID from URL query param (?output=main or ?output=alt). Defaults to "main". */
const OUTPUT_ID = new URLSearchParams(window.location.search).get("output") ?? "main"

function drawTickerAnnouncement(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  text: string,
  scrollOffset: number,
) {
  const bandHeight = Math.round(height * 0.085)
  const y = height - bandHeight

  // Translucent dark band — current slide content still visible above.
  ctx.fillStyle = "rgba(10, 12, 16, 0.82)"
  ctx.fillRect(0, y, width, bandHeight)

  // Subtle top border highlight
  ctx.fillStyle = "rgba(255, 255, 255, 0.08)"
  ctx.fillRect(0, y, width, 1)

  const fontSize = Math.round(bandHeight * 0.46)
  ctx.font = `500 ${fontSize}px "Inter Variable", system-ui, sans-serif`
  ctx.fillStyle = "#ffffff"
  ctx.textBaseline = "middle"
  ctx.textAlign = "left"

  // Marquee: draw twice for seamless wrap.
  const textWidth = ctx.measureText(text).width
  const gap = Math.round(width * 0.1)
  const totalCycle = textWidth + gap
  const x1 = width - (scrollOffset % totalCycle)
  ctx.fillText(text, x1, y + bandHeight / 2)
  ctx.fillText(text, x1 + totalCycle, y + bandHeight / 2)
}

function drawCalibrationOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  insets: { top: number; right: number; bottom: number; left: number },
) {
  const x = insets.left * width
  const y = insets.top * height
  const w = width * (1 - insets.left - insets.right)
  const h = height * (1 - insets.top - insets.bottom)

  ctx.save()
  ctx.fillStyle = "rgba(0,0,0,0.45)"
  ctx.fillRect(0, 0, width, y)
  ctx.fillRect(0, y + h, width, height - (y + h))
  ctx.fillRect(0, y, x, h)
  ctx.fillRect(x + w, y, width - (x + w), h)

  ctx.strokeStyle = "#22d3ee"
  ctx.lineWidth = Math.max(2, width * 0.002)
  ctx.strokeRect(x, y, w, h)

  ctx.strokeStyle = "rgba(34,211,238,0.35)"
  ctx.lineWidth = Math.max(1, width * 0.001)
  for (let i = 1; i < 3; i++) {
    const gx = x + (w * i) / 3
    ctx.beginPath(); ctx.moveTo(gx, y); ctx.lineTo(gx, y + h); ctx.stroke()
    const gy = y + (h * i) / 3
    ctx.beginPath(); ctx.moveTo(x, gy); ctx.lineTo(x + w, gy); ctx.stroke()
  }

  const m = Math.min(w, h) * 0.06
  ctx.strokeStyle = "#22d3ee"
  ctx.lineWidth = Math.max(2, width * 0.003)
  const corners: Array<[number, number, number, number]> = [
    [x, y, m, m],
    [x + w, y, -m, m],
    [x, y + h, m, -m],
    [x + w, y + h, -m, -m],
  ]
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath(); ctx.moveTo(cx + dx, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + dy); ctx.stroke()
  }

  const ccx = x + w / 2
  const ccy = y + h / 2
  const cross = Math.min(w, h) * 0.04
  ctx.beginPath()
  ctx.moveTo(ccx - cross, ccy); ctx.lineTo(ccx + cross, ccy)
  ctx.moveTo(ccx, ccy - cross); ctx.lineTo(ccx, ccy + cross)
  ctx.stroke()
  ctx.restore()
}

function drawSlideAnnouncement(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  text: string,
) {
  // Fully opaque background — takes over current slide content.
  ctx.fillStyle = "#000000"
  ctx.fillRect(0, 0, width, height)

  const padX = Math.round(width * 0.08)
  const maxWidth = width - padX * 2
  const baseSize = Math.round(height * 0.085)

  ctx.fillStyle = "#ffffff"
  ctx.textAlign = "left"
  ctx.textBaseline = "alphabetic"

  // Wrap text into lines; shrink font if too tall.
  let fontSize = baseSize
  let lines = wrapAnnouncement(ctx, text, maxWidth, fontSize)
  let lineHeight = Math.round(fontSize * 1.25)
  while (lines.length * lineHeight > height * 0.7 && fontSize > 24) {
    fontSize = Math.round(fontSize * 0.92)
    lines = wrapAnnouncement(ctx, text, maxWidth, fontSize)
    lineHeight = Math.round(fontSize * 1.25)
  }

  const blockHeight = lines.length * lineHeight
  let y = Math.round((height - blockHeight) / 2 + fontSize)
  for (const line of lines) {
    ctx.fillText(line, padX, y, maxWidth)
    y += lineHeight
  }
}

function wrapAnnouncement(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  fontSize: number,
): string[] {
  ctx.font = `600 ${fontSize}px "Inter Variable", system-ui, sans-serif`
  const out: string[] = []
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean)
    let line = ""
    for (const word of words) {
      const test = line ? `${line} ${word}` : word
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line)
        line = word
      } else {
        line = test
      }
    }
    if (line) out.push(line)
  }
  return out
}

const BLANK_LOGO_URL = "/manna-logo.png"

interface AnnouncementPayload {
  text: string
  mode: "ticker" | "slide"
  duration: number | null
  paused?: boolean
}

export function BroadcastCanvas() {
  const [youtubeSlide, setYoutubeSlide] = useState<ImageSlide | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const videoLoopRef = useRef<ReturnType<typeof startLoopingVideo> | null>(null)
  const videoUrlRef = useRef<string | null>(null)
  const cacheRef = useRef<PreparedSlides | null>(null)
  const activeFrameRef = useRef<PreparedFrame | null>(null)
  const latestData = useRef<BroadcastPayload | null>(null)
  const announcementRef = useRef<AnnouncementPayload | null>(null)
  const announcementTimerRef = useRef<number | null>(null)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())
  const ndiConfigRef = useRef<NdiConfigEventPayload>({
    active: false,
    fps: 24,
    width: 1920,
    height: 1080,
  })
  const ndiCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const lastPushRef = useRef(0)
  const pushingRef = useRef(false)
  const cancelAfterPaintRef = useRef<(() => void) | null>(null)

  const logDebug = useCallback((message: string, meta?: unknown) => {
    if (!import.meta.env.DEV) return
    if (meta === undefined) {
      console.debug(`[broadcast-output] ${message}`)
      return
    }
    console.debug(`[broadcast-output] ${message}`, meta)
  }, [])

  const tickerOffsetRef = useRef(0)
  const tickerRafRef = useRef<number | null>(null)

  const calibrationRef = useRef<CalibrationInsets>(IDENTITY_INSETS)
  const calibrationEditingRef = useRef(false)

  /** Paint the current `data + announcement` frame onto an arbitrary ctx. */
  const renderFrame = useCallback(
    (ctx: CanvasRenderingContext2D, width: number, height: number) => {
      const data = latestData.current
      if (!data || data.hidden) {
        ctx.fillStyle = "#000"
        ctx.fillRect(0, 0, width, height)
        return
      }
      const announcement = announcementRef.current
      if (announcement?.mode === "slide") {
        drawSlideAnnouncement(ctx, width, height, announcement.text)
        return
      }
      const frame = activeFrameRef.current
      if (frame) {
        ctx.save()
        ctx.scale(width / frame.canvas.width, height / frame.canvas.height)
        frame.draw(ctx, videoLoopRef.current?.video ?? null)
        ctx.restore()
      } else {
        renderSlideFrame(ctx, data, width, height, imageCacheRef.current, videoLoopRef.current?.video ?? null)
      }
      if (announcement && announcement.mode === "ticker") {
        drawTickerAnnouncement(ctx, width, height, announcement.text, tickerOffsetRef.current)
      }
    },
    [],
  )

  const applyCalibrationTransform = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const fw = canvas.width || 1920
    const fh = canvas.height || 1080
    const t = insetsToTransform(calibrationRef.current, fw, fh)
    const fx = (t.offsetX / fw) * 100
    const fy = (t.offsetY / fh) * 100
    canvas.style.transformOrigin = "0 0"
    canvas.style.transform = `translate(${fx}%, ${fy}%) scale(${t.scale})`
  }, [])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const data = latestData.current
    if (data) {
      if (canvas.width !== data.theme.resolution.width) canvas.width = data.theme.resolution.width
      if (canvas.height !== data.theme.resolution.height) canvas.height = data.theme.resolution.height
    }
    renderFrame(ctx, canvas.width, canvas.height)
    if (calibrationEditingRef.current) {
      drawCalibrationOverlay(ctx, canvas.width, canvas.height, calibrationRef.current)
    }
    applyCalibrationTransform()
  }, [renderFrame, applyCalibrationTransform])

  // Drive the ticker animation. Re-renders only while a ticker is active so
  // we don't burn CPU during normal verse display.
  useEffect(() => {
    const loop = () => {
      const a = announcementRef.current
      if (a && a.mode === "ticker") {
        if (!a.paused) tickerOffsetRef.current += 2
        draw()
        tickerRafRef.current = requestAnimationFrame(loop)
      } else {
        tickerRafRef.current = null
      }
    }
    const start = () => {
      if (tickerRafRef.current == null) tickerRafRef.current = requestAnimationFrame(loop)
    }
    const id = window.setInterval(() => {
      const a = announcementRef.current
      if (a && a.mode === "ticker") start()
    }, 250)
    return () => {
      window.clearInterval(id)
      if (tickerRafRef.current != null) cancelAnimationFrame(tickerRafRef.current)
      tickerRafRef.current = null
    }
  }, [draw])

  useEffect(() => {
    let unlisten: (() => void) | undefined
    void listen<{ insets: CalibrationInsets; editing: boolean }>(
      "projector:calibration",
      (event) => {
        calibrationRef.current = event.payload.insets ?? IDENTITY_INSETS
        calibrationEditingRef.current = !!event.payload.editing
        applyCalibrationTransform()
        draw()
      },
    ).then((fn) => { unlisten = fn })
    return () => { unlisten?.() }
  }, [applyCalibrationTransform, draw])

  const preloadImage = useCallback((url: string, label: string) => {
    const cache = imageCacheRef.current
    if (cache.has(url)) return
    const img = new Image()
    img.onload = () => {
      cache.set(url, img)
      logDebug(`${label} loaded`, { url })
      draw()
    }
    img.onerror = () => {
      cache.delete(url)
      console.warn(`[broadcast-output] failed to load ${label}`, { url })
    }
    cache.set(url, img)
    img.src = resolveChurchAsset(url)
  }, [draw, logDebug])

  const preloadBackgroundImage = useCallback((theme: BroadcastTheme) => {
    const bg = theme.background
    if (bg.type === "video" && bg.video?.poster) preloadImage(bg.video.poster, "Video poster")
    if (bg.type === "image" && bg.image?.url) preloadImage(bg.image.url, "Background image")
    if (theme.logo?.url) preloadImage(theme.logo.url, "Logo")
  }, [preloadImage])

  const warmTheme = useCallback((theme: BroadcastTheme) => {
    preloadBackgroundImage(theme)
    void Promise.all([theme.verseText, theme.reference].map((text) =>
      document.fonts.load(`${text.fontWeight} 16px "${text.fontFamily}"`)
    )).then(draw).catch((error) => console.warn("[broadcast-output] font load failed", error))
  }, [draw, preloadBackgroundImage])

  const pushNdiFrame = useCallback(async () => {
    if (!ndiConfigRef.current.active) return
    if (pushingRef.current) return // back-pressure: skip if already pushing
    pushingRef.current = true

    try {
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext("2d")
      if (!ctx) return

      const targetWidth = ndiConfigRef.current.width
      const targetHeight = ndiConfigRef.current.height

      let sourceCtx = ctx
      let sourceWidth = canvas.width
      let sourceHeight = canvas.height

      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
        const ndiCanvas = ndiCanvasRef.current ?? document.createElement("canvas")
        ndiCanvas.width = targetWidth
        ndiCanvas.height = targetHeight
        const ndiCtx = ndiCanvas.getContext("2d")
        if (!ndiCtx) return
        ndiCtx.drawImage(canvas, 0, 0, targetWidth, targetHeight)
        ndiCanvasRef.current = ndiCanvas
        sourceCtx = ndiCtx
        sourceWidth = targetWidth
        sourceHeight = targetHeight
      }

      const imageData = sourceCtx.getImageData(0, 0, sourceWidth, sourceHeight)
      const rgbaBase64 = uint8ToBase64(imageData.data)

      const request: NdiFrameRequest = {
        outputId: OUTPUT_ID,
        width: sourceWidth,
        height: sourceHeight,
        rgbaBase64,
      }

      await invoke("push_ndi_frame", { request })
      lastPushRef.current = Date.now()
    } catch (error) {
      console.warn("[broadcast-output] push_ndi_frame failed", error)
    } finally {
      pushingRef.current = false
    }
  }, [])

  /** Push a burst of 3 frames after content changes (NDI receivers need a few frames to sync) */
  const pushNdiBurst = useCallback(() => {
    void pushNdiFrame()
    setTimeout(() => void pushNdiFrame(), 150)
    setTimeout(() => void pushNdiFrame(), 300)
  }, [pushNdiFrame])

  const syncYouTube = useCallback(() => {
    const data = latestData.current
    const slide = data?.fullscreenImage
    if (!data || data.hidden || announcementRef.current || slide?.mediaType !== "youtube") {
      setYoutubeSlide(null)
      return
    }
    if (ndiConfigRef.current.active) {
      setYoutubeSlide(null)
      if (OUTPUT_ID === "main") {
        void emit("broadcast:youtube-status", {
          url: slide.url,
          state: "error",
          message: "YouTube needs HDMI or a projector output. Stop NDI before playing it.",
        }).catch(() => {})
      }
      return
    }
    setYoutubeSlide((current) =>
      current?.url === slide.url && current.playbackId === slide.playbackId && current.volume === slide.volume ? current : slide
    )
  }, [])

  const syncVideo = useCallback((prepared?: PreparedFrame) => {
    const data = latestData.current
    const canPlay = data && !data.hidden && !data.notes && announcementRef.current?.mode !== "slide"
    const url = canPlay ? videoFor(data) : null
    const oldVideo = videoLoopRef.current?.video
    const replaceStalled = prepared?.video && prepared.video !== oldVideo && (oldVideo?.readyState ?? 0) < 2
    if (url === videoUrlRef.current && !replaceStalled) return
    const clearLoop = () => {
      const loop = videoLoopRef.current
      if (loop && cacheRef.current?.invalidateVideo(loop.video)) {
        void emit("broadcast:preparation-invalidated", { outputId: OUTPUT_ID }).catch(() => {})
      }
      loop?.stop()
      videoLoopRef.current = null
      videoUrlRef.current = null
    }
    clearLoop()
    videoUrlRef.current = url
    const video = prepared?.videoUrl === url ? prepared.video ?? undefined : undefined
    if (video && prepared) prepared.ownedVideo = false
    if (url) videoLoopRef.current = startLoopingVideo(resolveChurchAsset(url), () => {
      draw()
      if (ndiConfigRef.current.active && Date.now() - lastPushRef.current >= 1000 / ndiConfigRef.current.fps) void pushNdiFrame()
    }, () => {
      clearLoop()
      draw()
    }, video)
  }, [draw, pushNdiFrame])

  useEffect(() => {
    // Set initial canvas size
    const canvas = canvasRef.current
    if (canvas) {
      canvas.width = 1920
      canvas.height = 1080
      const ctx = canvas.getContext("2d")
      if (ctx) {
        ctx.fillStyle = "#000"
        ctx.fillRect(0, 0, 1920, 1080)
      }
    }

    const currentWindow = getCurrentWebviewWindow()
    logDebug("Listener registration started", { label: currentWindow.label })
    const unlistenPreload = currentWindow.listen<{ theme: BroadcastTheme }>(`broadcast:preload:${OUTPUT_ID}`, (event) => {
      warmTheme(event.payload.theme)
    })
    let disposed = false
    let liveGeneration = 0
    const cache = new PreparedSlides((data, signal) => prepareFrame(data, signal, url =>
      url === videoUrlRef.current ? videoLoopRef.current?.video ?? null : null,
      (phase, elapsedMs) => logDetectionTiming(data.verse?.timing, "frame_preparation", { output: OUTPUT_ID, phase, elapsed_ms: elapsedMs })))
    cacheRef.current = cache
    const unlistenPrewarm = currentWindow.listen<{ data: BroadcastPayload }>(`broadcast:prewarm:${OUTPUT_ID}`, event => {
      if (disposed) return
      const { data } = event.payload
      const started = performance.now()
      void cache.prepare(data, true).then(() => {
        logDetectionTiming(data.verse?.timing, "detection_prepared", { output: OUTPUT_ID, elapsed_ms: performance.now() - started })
      }).catch(() => {})
    })
    const unlistenPrepare = currentWindow.listen<{ requestId: string; data: BroadcastPayload }>(`broadcast:prepare:${OUTPUT_ID}`, event => {
      if (disposed) return
      const { requestId, data } = event.payload
      const started = performance.now()
      void cache.prepare(data).then(() => {
        logDetectionTiming(data.verse?.timing, "preparation_ack", { output: OUTPUT_ID, request_id: requestId, elapsed_ms: performance.now() - started })
        if (!disposed) return emit("broadcast:prepared", { requestId, outputId: OUTPUT_ID, status: "ready" })
      }, error => {
        if (!disposed) return emit("broadcast:prepared", { requestId, outputId: OUTPUT_ID, status: "error", error: String(error instanceof Error ? error.message : error) })
      }).catch(() => {})
    })
    const apply = (data: BroadcastPayload, frame: PreparedFrame | null, receivedAt = Date.now(), preparationMs = 0) => {
      const previous = activeFrameRef.current
      activeFrameRef.current = frame
      const renderStarted = performance.now()
      latestData.current = data
      syncVideo(frame ?? undefined)
      previous?.dispose()
      syncYouTube()
      if (!frame) warmTheme(data.theme)
      if (!frame && data.blankLogo) {
        preloadImage(data.blankLogoUrl || BLANK_LOGO_URL, "Blank logo")
      }
      const slide = data.fullscreenImage
      const poster = slide?.mediaType === "youtube" ? undefined : slide?.mediaType ? slide.poster : slide?.url
      if (!frame && poster) preloadImage(poster, "Fullscreen media poster")
      const portraitUrl = getSpeakerPortraitUrl(data.fullscreenImage)
      if (!frame && portraitUrl) {
        preloadImage(portraitUrl, "Speaker portrait")
        preloadImage(SPEAKER_LOGO_MARK, "EWC mark")
      }
      logDebug("Received broadcast:verse-update", {
        hasVerse: Boolean(data.verse),
        blankLogo: Boolean(data.blankLogo),
        themeId: data.theme.id,
      })
      draw()
      const drawMs = Math.round(performance.now() - renderStarted)
      void info(`[BROADCAST-PREPARATION] output=${OUTPUT_ID} preparation_ms=${Math.round(preparationMs)} cache_hit=${frame && preparationMs === 0 ? 1 : 0}`).catch(() => {})
      logDetectionTiming(data.verse?.timing, "output_draw", { output: OUTPUT_ID, draw_ms: drawMs, preparation_ms: Math.round(preparationMs), cache_hit: !!frame && preparationMs === 0 })
      cancelAfterPaintRef.current?.()
      cancelAfterPaintRef.current = afterBroadcastPaint(() => {
        if (data.sentAt != null) {
          const pendingImages = [...imageCacheRef.current.values()].filter((image) => !image.complete).length
          void info(`[BROADCAST-TIMING] output=${OUTPUT_ID} transport_ms=${receivedAt - data.sentAt} draw_ms=${drawMs} paint_opportunity_ms=${Date.now() - data.sentAt} pending_images=${pendingImages}`)
            .catch(() => {})
        }
        const timing = data.verse?.timing
        if (timing) logDetectionTiming(timing, "paint_opportunity", {
          output: OUTPUT_ID,
          since_output_received_ms: timingElapsed(timing.output_received),
          since_go_live_committed_ms: timingElapsed(timing.go_live_committed),
        })
        pushNdiBurst()
      })
    }
    const unlisten = currentWindow.listen<BroadcastPayload>(`broadcast:verse-update:${OUTPUT_ID}`, event => {
      if (disposed) return
      const data = event.payload
      if (data.verse?.timing) data.verse = { ...data.verse, timing: markDetectionTiming(data.verse.timing, "output_received") }
      const receivedAt = Date.now()
      const started = performance.now()
      const generation = ++liveGeneration
      if (data.hidden || data.fullscreenImage?.mediaType === "youtube" || (!data.verse && !data.fullscreenImage && !data.blankLogo && !data.notes)) {
        apply(data, null)
        return
      }
      const ready = cache.take(data)
      if (ready) { apply(data, ready); return }
      void cache.prepare(data).then(() => {
        if (!disposed && generation === liveGeneration) {
          const frame = cache.take(data)
          if (frame) apply(data, frame, receivedAt, performance.now() - started)
        }
      }, error => {
        if (!disposed && generation === liveGeneration) return emit("broadcast:preparation-error", { outputId: OUTPUT_ID, error: String(error instanceof Error ? error.message : error) })
      }).catch(() => {})
    })

    const unlistenAnnouncement = currentWindow.listen<AnnouncementPayload | null>(`broadcast:announcement:${OUTPUT_ID}`, (event) => {
      announcementRef.current = event.payload
      syncVideo()
      syncYouTube()
      tickerOffsetRef.current = 0
      if (announcementTimerRef.current !== null) {
        clearTimeout(announcementTimerRef.current)
        announcementTimerRef.current = null
      }
      if (event.payload && event.payload.duration) {
        announcementTimerRef.current = window.setTimeout(() => {
          announcementRef.current = null
          syncVideo()
          syncYouTube()
          announcementTimerRef.current = null
          draw()
          pushNdiBurst()
        }, event.payload.duration * 1000)
      }
      logDebug("Received broadcast:announcement", event.payload)
      draw()
      pushNdiBurst()
    })

    const unlistenNdiConfig = currentWindow.listen<NdiConfigEventPayload>(`broadcast:ndi-config:${OUTPUT_ID}`, (event) => {
      ndiConfigRef.current = event.payload
      syncYouTube()
      logDebug("Received broadcast:ndi-config", event.payload)
      // Push burst when NDI becomes active
      if (event.payload.active) pushNdiBurst()
    })

    // Request current NDI status on mount (fixes race condition
    // where NDI is started before this window opens)
    void invoke<{ active: boolean; width: number; height: number; fps: number } | null>("get_ndi_status", { outputId: OUTPUT_ID })
      .then((status) => {
        if (status && status.active) {
          ndiConfigRef.current = {
            active: true,
            fps: status.fps,
            width: status.width,
            height: status.height,
          }
          syncYouTube()
          logDebug("Fetched NDI status on mount", status)
        }
      })
      .catch(() => {
        // Command may not exist yet
      })

    void Promise.all([unlisten, unlistenPrepare, unlistenPrewarm, unlistenPreload, unlistenAnnouncement, unlistenNdiConfig]).then(() => { if (!disposed) return currentWindow.emitTo("main", "broadcast:output-ready", { outputId: OUTPUT_ID }) }).then(() => {
      logDebug("Sent broadcast:output-ready")
    }).catch(() => {
      console.warn("[broadcast-output] failed to send output-ready event")
    })

    return () => {
      disposed = true
      liveGeneration++
      cache.clear()
      cacheRef.current = null
      activeFrameRef.current?.dispose()
      activeFrameRef.current = null
      videoLoopRef.current?.stop()
      videoLoopRef.current = null
      videoUrlRef.current = null
      cancelAfterPaintRef.current?.()
      unlisten.then((fn) => fn())
      unlistenPreload.then((fn) => fn())
      unlistenPrepare.then((fn) => fn())
      unlistenPrewarm.then((fn) => fn())
      unlistenAnnouncement.then((fn) => fn())
      unlistenNdiConfig.then((fn) => fn())
      if (announcementTimerRef.current !== null) {
        clearTimeout(announcementTimerRef.current)
      }
    }
  }, [draw, logDebug, warmTheme, preloadImage, pushNdiFrame, pushNdiBurst, syncVideo, syncYouTube])

  // Slow keepalive: push one frame every 2s if idle (prevents NDI receivers from dropping the source)
  useEffect(() => {
    const timer = setInterval(() => {
      if (!ndiConfigRef.current.active) return
      const elapsed = Date.now() - lastPushRef.current
      if (elapsed > 2000) void pushNdiFrame()
    }, 2000)
    return () => clearInterval(timer)
  }, [pushNdiFrame])

  // Fullscreen: F / F11 toggles, Esc exits. Also double-click on canvas.
  useEffect(() => {
    const win = getCurrentWebviewWindow()
    const toggle = async () => {
      try {
        const isFs = await win.isFullscreen()
        await win.setFullscreen(!isFs)
      } catch (e) {
        console.warn("[broadcast] fullscreen toggle failed", e)
      }
    }
    const exit = async () => {
      try {
        if (await win.isFullscreen()) await win.setFullscreen(false)
      } catch (e) {
        console.warn("[broadcast] fullscreen exit failed", e)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "f" || e.key === "F" || e.key === "F11") {
        e.preventDefault()
        void toggle()
      } else if (e.key === "Escape") {
        void exit()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const handleDoubleClick = useCallback(async () => {
    const win = getCurrentWebviewWindow()
    try {
      const isFs = await win.isFullscreen()
      await win.setFullscreen(!isFs)
    } catch (e) {
      console.warn("[broadcast] fullscreen toggle failed", e)
    }
  }, [])

  return (
    <>
      <canvas
      ref={canvasRef}
      onDoubleClick={handleDoubleClick}
      style={{
        width: "100vw",
        height: "100vh",
        display: "block",
        objectFit: "contain",
      }}
    />
      {youtubeSlide && (
        <YouTubePlayer
          key={youtubeSlide.playbackId ?? youtubeSlide.url}
          url={youtubeSlide.url}
          muted={OUTPUT_ID !== "main"}
          volume={youtubeSlide.volume ?? 100}
        />
      )}
    </>
  )
}

const root = document.getElementById("broadcast-root")!
if (root) void initializeChurchAssets().then(() => createRoot(root).render(<BroadcastCanvas />))
