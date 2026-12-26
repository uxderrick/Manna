import { toVerseRenderData } from "@/hooks/use-broadcast"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import type { VerseRenderData } from "@/types"
import { frameKey, type BroadcastPayload } from "./broadcast-frame"

/** Speculation never changes Preview, the queue, or live content. */
export function startDetectionPreparation(
  framesFor: (verse: VerseRenderData) => Record<string, BroadcastPayload>,
  send: (
    frames: Record<string, BroadcastPayload>,
    current: () => boolean
  ) => void
) {
  let key = "",
    stopped = false
  const warm = () => {
    const detection = useDetectionStore.getState().detections[0]
    const translation = useBibleStore
      .getState()
      .translations.find((t) => t.id === detection?.translation_id)
    if (!detection?.verse_text || !translation) {
      key = ""
      return
    }
    const verse = toVerseRenderData(
      {
        id: 0,
        translation_id: translation.id,
        book_number: detection.book_number,
        book_name: detection.book_name,
        book_abbreviation: "",
        chapter: detection.chapter,
        passage: detection.passage,
        verse: detection.verse,
        text: detection.verse_text,
      },
      translation.abbreviation
    )
    verse.timing = detection.timing
    const frames = framesFor(verse)
    const next = frameKey(frames.main) + frameKey(frames.alt)
    if (key === next) return
    key = next
    send(frames, () => !stopped && key === next)
  }
  const unsubscribe = [
    useDetectionStore.subscribe(() => warm()),
    useBibleStore.subscribe(() => warm()),
    useBroadcastStore.subscribe(() => warm()),
  ]
  warm()
  return {
    refresh: () => {
      key = ""
      warm()
    },
    stop: () => {
      stopped = true
      unsubscribe.forEach((fn) => fn())
    },
  }
}
