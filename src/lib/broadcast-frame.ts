import type {
  BroadcastTheme,
  ImageSlide,
  NotesSlide,
  VerseRenderData,
} from "@/types"
import { renderVerse } from "./verse-renderer"
import { renderNotes } from "./notes-renderer"
import { drawImageSlide } from "./image-slide-renderer"
import { drawVideoCover } from "./looping-video"
import { getSpeakerPortraitUrl, SPEAKER_LOGO_MARK } from "./speaker-portrait"

export interface BroadcastPayload {
  sentAt?: number
  hidden?: boolean
  theme: BroadcastTheme
  verse: VerseRenderData | null
  blankLogo?: boolean
  blankVideoUrl?: string | null
  blankLogoUrl?: string
  fullscreenImage?: ImageSlide | null
  notes?: NotesSlide | null
}
export function frameKey(data: BroadcastPayload): string {
  if (data.fullscreenImage)
    return JSON.stringify([data.theme.resolution, data.fullscreenImage])
  if (data.notes) return JSON.stringify([data.theme, data.notes])
  if (data.blankLogo)
    return JSON.stringify([
      data.theme.resolution,
      data.blankLogoUrl || "/manna-logo.png",
      data.blankVideoUrl ?? null,
    ])
  const verse = data.verse ? { ...data.verse } : null
  if (verse) delete verse.timing
  return JSON.stringify([data.theme, verse])
}
export function videoFor(data: BroadcastPayload): string | null {
  if (data.notes) return null
  if (data.fullscreenImage)
    return data.fullscreenImage.mediaType === "video"
      ? data.fullscreenImage.url
      : null
  if (data.blankLogo) return data.blankVideoUrl ?? null
  return data.theme.background.type === "video"
    ? (data.theme.background.video?.url ?? null)
    : null
}
export function renderSlideFrame(
  ctx: CanvasRenderingContext2D,
  data: BroadcastPayload,
  width: number,
  height: number,
  images: Map<string, HTMLImageElement>,
  video: HTMLVideoElement | null = null
) {
  if (data.fullscreenImage) {
    const slide = data.fullscreenImage
    drawImageSlide(
      ctx,
      images.get(slide.mediaType ? (slide.poster ?? "") : slide.url),
      slide,
      width,
      height,
      images.get(getSpeakerPortraitUrl(slide) ?? ""),
      images.get(SPEAKER_LOGO_MARK),
      video ?? undefined
    )
  } else if (data.notes) {
    renderNotes(ctx, data.theme, data.notes, width, height)
  } else if (data.blankLogo) {
    ctx.fillStyle = "#000"
    ctx.fillRect(0, 0, width, height)
    if (drawVideoCover(ctx, video, width, height)) return
    const image = images.get(data.blankLogoUrl || "/manna-logo.png")
    if (image?.naturalWidth) {
      const scale =
        (Math.min(width, height) * 0.99) /
        Math.max(image.naturalWidth, image.naturalHeight)
      const w = image.naturalWidth * scale,
        h = image.naturalHeight * scale
      ctx.drawImage(image, (width - w) / 2, (height - h) / 2, w, h)
    }
  } else if (
    !renderVerse(ctx, data.theme, data.verse, {
      scale: 1,
      imageCache: images,
      backgroundVideo: video,
    })
  ) {
    ctx.fillStyle = "#000"
    ctx.fillRect(0, 0, width, height)
  }
}
