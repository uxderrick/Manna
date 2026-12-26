export interface SlideTextOverlay {
  layout: "title" | "announcement" | "prayer"
  title: string
  body: string
}

export interface PrayerSlideContent {
  background: "hands" | "cross-light"
  points: string[]
}

export interface ImageSlide {
  url: string
  label: string
  mediaType?: "video" | "youtube"
  poster?: string
  playbackId?: string
  volume?: number
  textOverlay?: SlideTextOverlay
  prayer?: { planItemId: number; content: PrayerSlideContent; index: number }
}

export interface VerseSegment {
  verseNumber?: number | string
  text: string
}

export interface TextHighlight {
  segmentIndex: number
  start: number
  end: number
  color: string
  sourceText: string
}

export interface WordHitBox {
  segmentIndex: number
  start: number
  end: number
  x: number
  y: number
  width: number
  height: number
}

export interface VerseRenderData {
  requestedVerse?: number
  passage?: import("./bible").Passage
  /** Internal identity of the song slide actually sent live. */
  songId?: string
  queueItemId?: string
  timing?: import("@/lib/detection-timing").DetectionTiming
  hideReference?: boolean
  reference: string
  segments: VerseSegment[]
  highlights?: TextHighlight[]
}

export interface NotesSlide {
  /** Source plan item — lets the selection drawer detect "is mine live?" */
  planItemId: number
  /** Optional header text. Empty string → no header rendered. */
  title: string
  bullets: Array<{ id: number; markdown: string }>
}

export interface RenderOptions {
  opacity?: number
  offsetX?: number
  offsetY?: number
  scale?: number // Scale factor for rendering at display size (e.g., 0.42 for 400px panel)
  imageCache?: Map<string, HTMLImageElement>
  backgroundVideo?: HTMLVideoElement | null
  collectWordHits?: boolean
}

export type TextHorizontalAlign = "left" | "center" | "right" | "justify"
export type TextVerticalAlign = "top" | "middle" | "bottom"
export type TextTransform = "none" | "uppercase" | "lowercase" | "capitalize"
export type TextDecoration = "none" | "underline" | "line-through"

export interface BroadcastTheme {
  id: string
  name: string
  builtin: boolean
  pinned: boolean
  createdAt: number
  updatedAt: number
  resolution: { width: number; height: number }
  background: {
    type: "solid" | "gradient" | "image" | "video" | "transparent"
    video?: { url: string; dimming: number; poster?: string } | null
    color: string
    gradient: {
      type: "linear" | "radial"
      angle: number
      stops: { color: string; position: number }[]
    } | null
    image: {
      url: string
      fit: "cover" | "contain" | "stretch"
      blur: number
      brightness: number
      tint: string | null
    } | null
  }
  textBox: {
    enabled: boolean
    color: string
    opacity: number
    borderRadius: number
    padding: number
  }
  verseText: {
    fontFamily: string
    fontSize: number
    fontWeight: number
    color: string
    horizontalAlign?: TextHorizontalAlign
    verticalAlign?: TextVerticalAlign
    textTransform?: TextTransform
    textDecoration?: TextDecoration
    lineHeight: number
    letterSpacing: number
    shadow: { color: string; blur: number; x: number; y: number } | null
    outline: { color: string; width: number } | null
    lineBreakMode: "flow" | "centered-lines"
    autoFit?: boolean
    minFontSize?: number
  }
  logo?: {
    url: string
    position: "top-left" | "top-right" | "bottom-left" | "bottom-right"
    size: number
    opacity: number
    margin: number
  } | null
  divider: {
    style: "none" | "line" | "dots"
    color: string
    width: number
    opacity: number
    dotCount: number
    dotSize: number
  }
  verseNumbers: {
    visible: boolean
    fontSize: number
    color: string
    superscript: boolean
  }
  reference: {
    opacity?: number
    fontFamily: string
    fontSize: number
    fontWeight: number
    color: string
    standalone?: {
      anchor:
        | "top-left"
        | "top-center"
        | "top-right"
        | "bottom-left"
        | "bottom-center"
        | "bottom-right"
      margin: number
    } | null
    horizontalAlign?: TextHorizontalAlign
    verticalAlign?: TextVerticalAlign
    textTransform?: TextTransform
    textDecoration?: TextDecoration
    uppercase: boolean
    letterSpacing: number
    position: "above" | "below" | "inline"
  }
  layout: {
    anchor:
      | "center"
      | "top-left"
      | "top-center"
      | "top-right"
      | "center-left"
      | "center-right"
      | "bottom-left"
      | "bottom-center"
      | "bottom-right"
    offsetX: number
    offsetY: number
    padding: { top: number; right: number; bottom: number; left: number }
    textAlign: "left" | "center" | "right"
    backgroundWidth: number
    backgroundHeight: number
    textAreaWidth: number
    textAreaHeight: number
    referenceGap?: number
  }
  transition: {
    type: "fade" | "slide" | "scale" | "none"
    duration: number
    easing: "linear" | "ease-in" | "ease-out" | "ease-in-out"
    direction: "up" | "down" | "left" | "right"
  }
}
