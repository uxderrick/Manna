import { logDetectionTiming } from "./detection-timing"
import { invoke } from "@tauri-apps/api/core"
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event"
import { WebviewWindow } from "@tauri-apps/api/webviewWindow"
import { toast } from "sonner"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePreparationStore } from "@/stores/preparation-store"
import { backgroundContext, withLiveBackground } from "./live-backgrounds"
import { frameKey, type BroadcastPayload } from "./broadcast-frame"
import { installPreparedTake, PreviewPreparation } from "./preview-preparation"

import type { VerseRenderData } from "@/types"
import { startDetectionPreparation } from "./detection-preparation"

type Acknowledgement = {
  requestId: string
  outputId: string
  status: "ready" | "error"
  error?: string
}

function previewFrames(verse: VerseRenderData | null = useBroadcastStore.getState().previewVerse): Record<string, BroadcastPayload> | null {
  const s = useBroadcastStore.getState()
  if (!verse) return null
  return Object.fromEntries(
    ["main", "alt"].map((output) => {
      const themeId = output === "main" ? s.activeThemeId : s.altActiveThemeId
      const theme =
        s.themes.find((theme) => theme.id === themeId) ?? s.themes[0]
      return [
        output,
        {
          theme: withLiveBackground(
            theme,
            s.backgrounds[backgroundContext(verse)]
          ),
          verse,
        },
      ]
    })
  )
}
function selectionKey() {
  const frames = previewFrames()
  return frames ? frameKey(frames.main) + frameKey(frames.alt) : ""
}
function liveKey() {
  const s = useBroadcastStore.getState()
  return JSON.stringify([
    s.liveVerse,
    s.blankLogo,
    s.fullscreenImage,
    s.liveNotes,
    s.outputHidden,
    s.announcement,
  ])
}

/** Runs only in the operator window. Assets are prepared in each output's own renderer. */
export function startPreviewPreparation(): () => void {
  let stopped = false
  let frames: Record<string, BroadcastPayload> | null = null
  let outputs: string[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let selected = ""
  let live = liveKey()
  const unlisteners: UnlistenFn[] = []
  let detectionPreparation: ReturnType<typeof startDetectionPreparation> | undefined
  const coordinator = new PreviewPreparation((state) => {
    if (stopped) return
    if (state.phase !== "preparing") clearTimeout(timer)
    logDetectionTiming(frames?.main.verse?.timing, "preparation_status", { phase: state.phase, request_id: state.requestId, waiting: state.waiting })
    usePreparationStore.setState({ ...state, error: state.error }, false)
  })
  const fail = (id: string, error: unknown) =>
    coordinator.fail(id, error instanceof Error ? error.message : String(error))
  const deadline = (id: string) => {
    clearTimeout(timer)
    timer = setTimeout(
      () => fail(id, "The output did not finish preparing. Try again."),
      15_000
    )
  }
  const send = (id: string, outputId: string) => {
    if (frames && outputs.includes(outputId)) {
      void emit(`broadcast:prepare:${outputId}`, {
        requestId: id,
        data: frames[outputId],
      }).catch((error) => fail(id, error))
    }
  }
  const stage = () => {
    if (stopped) return
    frames = previewFrames()
    selected = selectionKey()
    const id = crypto.randomUUID()
    outputs = frames ? ["main"] : []
    coordinator.stage(id, frames ? ["main", "output-discovery"] : [])
    if (!frames) return
    deadline(id)
    const discoveryStarted = performance.now()
    void Promise.all([
      invoke("ensure_broadcast_window", { outputId: "main" }),
      invoke<boolean>("is_broadcast_open", { outputId: "alt" }),
    ])
      .then(([, alt]) => {
        if (stopped || coordinator.state.requestId !== id) return
        logDetectionTiming(frames?.main.verse?.timing, "preparation_discovery", { elapsed_ms: performance.now() - discoveryStarted, request_id: id })
        if (alt) {
          outputs.push("alt")
          coordinator.requireOutput("alt")
        }
        for (const output of outputs) send(id, output)
        coordinator.complete(id, "output-discovery")
      })
      .catch((error) => {
        if (!stopped) fail(id, error)
      })
  }
  usePreparationStore.setState({ retry: stage })
  const register = async () => {
    await Promise.all(
      [
        listen<Acknowledgement>("broadcast:prepared", ({ payload }) => {
          if (stopped || !outputs.includes(payload.outputId)) return
          if (payload.status === "ready")
            coordinator.complete(payload.requestId, payload.outputId)
          else
            fail(
              payload.requestId,
              payload.error ?? "The slide could not be prepared."
            )
        }),
        listen<{ outputId?: string }>(
          "broadcast:output-ready",
          ({ payload }) => {
            if (stopped) return
            const output = payload?.outputId ?? "main"
            if (output !== "main" && output !== "alt") return
            useBroadcastStore.getState().syncBroadcastOutputFor(output)
            detectionPreparation?.refresh()
            if (!frames) return
            if (!outputs.includes(output)) outputs.push(output)
            coordinator.requireOutput(output)
            deadline(coordinator.state.requestId)
            send(coordinator.state.requestId, output)
          }
        ),
        listen<{ outputId: string }>(
          "broadcast:preparation-invalidated",
          ({ payload }) => {
            if (!stopped && frames && outputs.includes(payload.outputId))
              stage()
          }
        ),
        listen<{ error: string }>(
          "broadcast:preparation-error",
          ({ payload }) => {
            if (!stopped)
              toast.error("Slide could not go live", {
                description: payload.error,
              })
          }
        ),
      ].map(async (registration) => {
        const unlisten = await registration
        if (stopped) unlisten()
        else unlisteners.push(unlisten)
      })
    )
    if (stopped) return
    stage()
    // Window creation and WebView startup must not wait for the first Go Live click.
    if (!frames) {
      void invoke("ensure_broadcast_window", { outputId: "main" }).catch(error =>
        console.warn("[broadcast-preparation] hidden output startup failed", error)
      )
    }
    detectionPreparation = startDetectionPreparation(
      verse => previewFrames(verse)!,
      (candidates, current) => {
        void Promise.all([
          invoke("ensure_broadcast_window", { outputId: "main" }),
          invoke<boolean>("is_broadcast_open", { outputId: "alt" }),
        ]).then(([, alt]) => {
          if (!current()) return
          return Promise.all((alt ? ["main", "alt"] : ["main"]).map(outputId =>
            emit(`broadcast:prewarm:${outputId}`, { data: candidates[outputId] })
          ))
        }).catch(() => { /* Speculative failure must not interrupt Preview or live. */ })
      }
    )
    installPreparedTake((commit) => {
      const key = selected
      const id = coordinator.state.requestId
      const requestedLive = liveKey()
      const checksStarted = performance.now()
      // A closed/reloaded output cannot inherit the old Ready status.
      void Promise.all(
        ["main", "alt"].map((outputId) =>
          invoke<boolean>("is_broadcast_open", { outputId })
        )
      )
        .then(([main, alt]) => {
          logDetectionTiming(frames?.main.verse?.timing, "take_window_checks", { elapsed_ms: performance.now() - checksStarted, request_id: id })
          if (
            stopped ||
            key !== selectionKey() ||
            id !== coordinator.state.requestId ||
            requestedLive !== liveKey()
          )
            return
          if (!main || alt !== outputs.includes("alt")) stage()
          coordinator.take(() => {
            if (key !== selectionKey()) return
            commit()
            void showPreparedOutput(liveKey()).catch((error) =>
              toast.error("Could not show projector", {
                description: String(error),
              })
            )
          })
        })
        .catch((error) => fail(id, error))
    })
  }
  void register().catch((error) => {
    if (!stopped) {
      stage()
      fail(coordinator.state.requestId, error)
    }
  })
  const unsubscribe = useBroadcastStore.subscribe(() => {
    const nextLive = liveKey()
    if (nextLive !== live) {
      live = nextLive
      coordinator.cancelTake()
    }
    if (selected !== selectionKey()) stage()
  })
  return () => {
    stopped = true
    clearTimeout(timer)
    unsubscribe()
    detectionPreparation?.stop()
    unlisteners.forEach((fn) => fn())
    installPreparedTake(null)
    usePreparationStore.setState({
      requestId: "",
      phase: "idle",
      waiting: false,
      error: undefined,
      retry: () => {},
    })
  }
}

async function showPreparedOutput(expectedLive: string) {
  const window = await WebviewWindow.getByLabel("broadcast")
  if (window && (await window.isVisible())) return
  const ndi = await invoke<{ active: boolean } | null>("get_ndi_status", {
    outputId: "main",
  })
  if (ndi?.active || liveKey() !== expectedLive) return
  await invoke("open_broadcast_window", {
    outputId: "main",
    monitorIndex: useBroadcastStore.getState().projectorMonitorIndex ?? 0,
  })
}
