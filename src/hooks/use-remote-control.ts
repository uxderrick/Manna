import { useEffect } from "react"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import { invoke } from "@tauri-apps/api/core"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useBibleStore } from "@/stores/bible-store"
import { useQueueStore } from "@/stores/queue-store"
import { useSettingsStore } from "@/stores/settings-store"
import { queueVerseToRenderData, toVerseRenderData } from "@/hooks/use-broadcast"
import type { Verse } from "@/types"

/**
 * Listens for remote control events from the Rust backend (OSC / HTTP API)
 * and dispatches them to the appropriate Zustand stores.
 *
 * Mount this hook once at the app root level.
 */
export function useRemoteControl() {
  useEffect(() => {
    let cancelled = false
    const unlisteners: UnlistenFn[] = []

    async function setup() {
      // remote:next — advance queue to next verse and present it
      const u1 = await listen("remote:next", () => {
        if (cancelled) return
        const { items, activeIndex } = useQueueStore.getState()
        if (items.length === 0) return

        const currentIndex = activeIndex ?? findCurrentVerseIndex()
        const nextIndex = Math.min(
          currentIndex === null ? 0 : currentIndex + 1,
          items.length - 1
        )
        useQueueStore.getState().setActive(nextIndex)
        presentQueueItem(nextIndex)
      })
      unlisteners.push(u1)

      // remote:prev — go to previous verse in queue and present it
      const u2 = await listen("remote:prev", () => {
        if (cancelled) return
        const { items, activeIndex } = useQueueStore.getState()
        if (items.length === 0) return

        const currentIndex = activeIndex ?? findCurrentVerseIndex()
        const prevIndex = Math.max(
          currentIndex === null ? 0 : currentIndex - 1,
          0
        )
        useQueueStore.getState().setActive(prevIndex)
        presentQueueItem(prevIndex)
      })
      unlisteners.push(u2)

      // remote:theme — switch active theme by name
      const u3 = await listen<string>("remote:theme", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const name = payload?.name as string | undefined
        if (!name) return

        const { themes } = useBroadcastStore.getState()
        const theme = themes.find(
          (t) => t.name.toLowerCase() === name.toLowerCase()
        )
        if (theme) {
          useBroadcastStore.getState().setActiveTheme(theme.id)
        }
      })
      unlisteners.push(u3)

      // remote:opacity — set broadcast output opacity
      const u4 = await listen<string>("remote:opacity", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const value = payload?.value as number | undefined
        if (value === undefined) return
        // Opacity is stored on the live verse rendering; for now broadcast
        // store doesn't have a dedicated opacity field — this is a placeholder
        // that can be wired when the broadcast store adds opacity support.
        void value
      })
      unlisteners.push(u4)

      // remote:on_air — toggle live broadcast state
      const u5 = await listen<string>("remote:on_air", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const active = payload?.active as boolean | undefined
        if (active === undefined) return
        useBroadcastStore.getState().setLive(active)
      })
      unlisteners.push(u5)

      // remote:show — show broadcast output
      const u6 = await listen("remote:show", () => {
        if (cancelled) return
        useBroadcastStore.getState().setLive(true)
      })
      unlisteners.push(u6)

      // remote:hide — hide broadcast output
      const u7 = await listen("remote:hide", () => {
        if (cancelled) return
        useBroadcastStore.getState().setLive(false)
      })
      unlisteners.push(u7)

      // remote:confidence — set detection confidence threshold
      const u8 = await listen<string>("remote:confidence", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const value = payload?.value as number | undefined
        if (value === undefined) return
        useSettingsStore.getState().setConfidenceThreshold(value)
      })
      unlisteners.push(u8)
    }

    setup()

    // Only push status when the HTTP API server is actually running —
    // otherwise we wake every second to invoke a backend command that
    // immediately errors. Poll the server's running flag at a slow cadence
    // and run the fast push loop only while it's up.
    let pushInterval: ReturnType<typeof setInterval> | null = null
    let httpRunning = false

    const ensurePushLoop = (running: boolean) => {
      if (running && !pushInterval) {
        pushInterval = setInterval(syncStatusSnapshot, 1000)
        // Push immediately so the first /api/v1/status hit isn't stale.
        syncStatusSnapshot()
      } else if (!running && pushInterval) {
        clearInterval(pushInterval)
        pushInterval = null
      }
    }

    const checkHttpStatus = async () => {
      try {
        const status = await invoke<{ running: boolean }>("get_http_status")
        if (cancelled) return
        if (status.running !== httpRunning) {
          httpRunning = status.running
          ensurePushLoop(httpRunning)
        }
      } catch {
        if (httpRunning) {
          httpRunning = false
          ensurePushLoop(false)
        }
      }
    }

    checkHttpStatus()
    const pollInterval = setInterval(checkHttpStatus, 5000)

    return () => {
      cancelled = true
      unlisteners.forEach((fn) => fn())
      clearInterval(pollInterval)
      if (pushInterval) clearInterval(pushInterval)
    }
  }, [])
}

/**
 * Find the index of the currently displayed verse in the queue.
 * Returns null if the live verse doesn't match any queue item.
 */
function findCurrentVerseIndex(): number | null {
  const { liveVerse } = useBroadcastStore.getState()
  if (!liveVerse) return null

  const { items } = useQueueStore.getState()
  const index = items.findIndex(
    (item) => item.kind !== "image" && item.reference === liveVerse.reference
  )
  return index >= 0 ? index : null
}

/**
 * Present a queue item at the given index to the live display.
 * Mirrors the logic from QueueItemRow's handlePresent.
 */
async function presentQueueItem(index: number) {
  try {
    const { items } = useQueueStore.getState()
    const item = items[index]
    if (!item) return
    if (item.kind === "song-stanza") {
      // Song stanza — render via song-store lookup; no Bible DB fetch needed.
      const { useSongStore } = await import("@/stores")
      const { songStanzaToRenderData } = await import("@/lib/song-to-render")
      const song = useSongStore.getState().getSong(item.songId)
      const render = songStanzaToRenderData(item, song)
      if (render) useBroadcastStore.getState().setLiveVerse(render)
      return
    }

    if (item.kind !== "verse") return

    const { verse } = item

    // Fetch the full verse from the backend to ensure we have complete data
    // (AI-detected queue items may have partial verse objects)
    const fullVerse = await invoke<Verse | null>("get_verse", {
      translationId: useBibleStore.getState().activeTranslationId,
      bookNumber: verse.book_number,
      chapter: verse.chapter,
      verse: verse.verse,
    })

    const verseToPresent = fullVerse ?? verse

    const bibleState = useBibleStore.getState()
    const translation =
      bibleState.translations.find(
        (t) => t.id === bibleState.activeTranslationId
      )?.abbreviation ?? "KJV"

    bibleState.selectVerse(verseToPresent)
    useBroadcastStore.getState().setLiveVerse(
      item.chunk
        ? queueVerseToRenderData(item, translation)
        : toVerseRenderData(verseToPresent, translation),
    )
  } catch (e) {
    console.warn("[remote-control] presentQueueItem failed:", e)
  }
}

/**
 * Push current frontend state to the Rust-managed StatusSnapshot.
 */
function syncStatusSnapshot() {
  const broadcast = useBroadcastStore.getState()
  const queue = useQueueStore.getState()
  const settings = useSettingsStore.getState()

  const activeTheme = broadcast.themes.find(
    (t) => t.id === broadcast.activeThemeId
  )

  invoke("update_remote_status", {
    onAir: broadcast.isLive,
    activeTheme: activeTheme?.name ?? null,
    liveVerse: broadcast.liveVerse?.reference ?? null,
    queueLength: queue.items.length,
    confidenceThreshold: settings.confidenceThreshold,
  }).catch(() => {
    // Silently ignore — HTTP server may not be running
  })
}

/**
 * Safely parse a JSON string payload from a Tauri event.
 */
function parsePayload(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (typeof raw === "object" && raw !== null) {
    return raw as Record<string, unknown>
  }
  return null
}
