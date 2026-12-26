import { scriptureReference } from "@/lib/passage"
import type { DetectionTiming } from "./detection-timing"
import { queueVerseToRenderData } from "@/hooks/use-broadcast"
import { bibleActions } from "@/hooks/use-bible"
import { useBroadcastStore, useQueueStore } from "@/stores"
import type { QueueItem, Verse } from "@/types"

function queueVerseInput(
  verse: Verse,
  confidence = 1
): Extract<QueueItem, { kind: "verse" }> {
  return {
    kind: "verse",
    id: crypto.randomUUID(),
    verse,
    reference: scriptureReference(verse),
    confidence,
    source: "manual",
    added_at: Date.now(),
  }
}

function sameVerse(a: Verse, b: Verse): boolean {
  return (
    a.book_number === b.book_number &&
    a.chapter === b.chapter &&
    (a.passage || b.passage
      ? a.translation_id === b.translation_id && scriptureReference(a) === scriptureReference(b)
      : a.verse === b.verse)
  )
}

function findFirstQueuedVerseIndex(verse: Verse): number {
  return useQueueStore
    .getState()
    .items.findIndex(
      (item) => item.kind === "verse" && sameVerse(item.verse, verse)
    )
}

export function addOrFindQueuedVerse(
  verse: Verse,
  confidence = 1
): {
  item: QueueItem | undefined
  index: number
} {
  const queue = useQueueStore.getState()
  const existingIndex = findFirstQueuedVerseIndex(verse)
  if (existingIndex >= 0) {
    const existing = queue.items[existingIndex]
    if (verse.passage && existing.kind === "verse" && existing.verse.verse !== verse.verse) {
      // A second request inside this passage becomes the anchor for translation switches.
      const items = queue.items.map(item =>
        item.kind === "verse" && (item === existing || (existing.chunk && item.chunk?.groupId === existing.chunk.groupId))
          ? { ...item, verse }
          : item
      )
      useQueueStore.setState({ items })
      return { item: items[existingIndex], index: existingIndex }
    }
    return { item: existing, index: existingIndex }
  }

  const index = queue.items.length
  const inserted = queue.addItem(queueVerseInput(verse, confidence))
  return { item: inserted[0], index }
}

export function previewQueuedVerse(verse: Verse, confidence = 1, timing?: DetectionTiming): void {
  const { item, index } = addOrFindQueuedVerse(verse, confidence)
  if (!item || item.kind !== "verse") return

  useQueueStore.getState().setActive(index)
  useBroadcastStore
    .getState()
    .setPreviewVerse(
      { ...queueVerseToRenderData(item), ...(timing ? { timing } : {}) }
    )
}

export function presentQueuedVerseLive(verse: Verse, confidence = 1, timing?: DetectionTiming): void {
  bibleActions.selectVerse(verse)
  bibleActions.navigateToVerse(verse.book_number, verse.chapter, verse.verse)
  previewQueuedVerse(verse, confidence, timing)
  useBroadcastStore.getState().goLive()
}
