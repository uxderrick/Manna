import { invoke } from "@tauri-apps/api/core"
import type { Verse } from "@/types"
import { useBibleStore } from "@/stores/bible-store"
import { retranslateBroadcastVerses } from "@/hooks/use-broadcast"
import { retranslateQueuedScriptures } from "./retranslate-queue-live"

interface TranslationRequest {
  id: number
  generation: number
}

let generation = 0
let worker: Promise<void> | null = null
let pending: TranslationRequest | null = null

function sameLocation(left: Verse | null, right: Verse): boolean {
  return (
    !!left &&
    left.book_number === right.book_number &&
    left.chapter === right.chapter &&
    left.verse === right.verse
  )
}

async function retranslateSelectedVerse(
  translationId: number,
  isCurrent: () => boolean
): Promise<void> {
  const selected = useBibleStore.getState().selectedVerse
  if (
    !selected ||
    selected.book_number <= 0 ||
    selected.chapter <= 0 ||
    selected.verse <= 0
  )
    return

  try {
    const translated = await invoke<Verse | null>("get_verse", {
      translationId,
      bookNumber: selected.book_number,
      chapter: selected.chapter,
      verse: selected.verse,
    })
    if (!translated || !isCurrent()) return
    if (sameLocation(useBibleStore.getState().selectedVerse, selected)) {
      useBibleStore.getState().selectVerse(translated)
    }
  } catch {
    // A missing selected verse must not prevent the queue or broadcast surfaces updating.
  }
}

function ensureWorker(): Promise<void> {
  if (worker) return worker

  worker = (async () => {
    while (pending) {
      const request = pending
      pending = null
      const isCurrent = () => request.generation === generation

      try {
        await invoke("set_active_translation", { translationId: request.id })
        if (!isCurrent()) continue

        const abbreviation =
          useBibleStore
            .getState()
            .translations.find((translation) => translation.id === request.id)
            ?.abbreviation ?? ""
        await Promise.allSettled([
          retranslateQueuedScriptures(request.id, { isCurrent }),
          retranslateBroadcastVerses(request.id, abbreviation, { isCurrent }),
          retranslateSelectedVerse(request.id, isCurrent),
        ])
      } catch (error) {
        console.error("[switch-translation]", error)
      }
    }
  })().finally(() => {
    worker = null
    if (pending) void ensureWorker()
  })

  return worker
}

/** Updates selection immediately, then serializes and coalesces native/UI work. */
export function switchTranslation(id: number): Promise<void> {
  const state = useBibleStore.getState()
  if (state.activeTranslationId === id && worker === null)
    return Promise.resolve()

  const request = { id, generation: ++generation }
  state.setActiveTranslation(id)
  pending = request
  return ensureWorker()
}
