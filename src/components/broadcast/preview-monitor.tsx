import { useMemo } from "react"
import { CheckIcon, LoaderCircleIcon, RotateCcwIcon } from "lucide-react"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePreparationStore } from "@/stores/preparation-store"
import { backgroundContext, withLiveBackground } from "@/lib/live-backgrounds"
import { CanvasVerse } from "@/components/ui/canvas-verse"

export function PreviewMonitor() {
  const verse = useBroadcastStore((s) => s.previewVerse)
  const themes = useBroadcastStore((s) => s.themes)
  const themeId = useBroadcastStore((s) => s.activeThemeId)
  const backgrounds = useBroadcastStore((s) => s.backgrounds)
  const goLive = useBroadcastStore((s) => s.goLive)
  const { phase, waiting, error, retry } = usePreparationStore()
  const choice = backgrounds[backgroundContext(verse)]
  const theme = useMemo(
    () =>
      withLiveBackground(
        themes.find((t) => t.id === themeId) ?? themes[0],
        choice
      ),
    [themes, themeId, choice]
  )

  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
        <span className="text-[9px] font-semibold tracking-widest text-white/35 uppercase">
          Preview
        </span>
        {verse && (
          <div className="flex items-center gap-2">
            <span
              role="status"
              aria-live="polite"
              title={error}
              className={`flex items-center gap-1 text-[10px] ${phase === "ready" ? "text-emerald-400" : phase === "error" ? "text-amber-400" : "text-white/50"}`}
            >
              {phase === "ready" ? (
                <>
                  <CheckIcon className="size-3" />
                  Ready
                </>
              ) : phase === "error" ? (
                "Couldn’t prepare"
              ) : (
                <>
                  <LoaderCircleIcon className="size-3 motion-safe:animate-spin" />
                  Preparing…
                </>
              )}
            </span>
            {phase === "error" ? (
              <button
                onClick={retry}
                className="flex items-center gap-1 rounded border border-amber-500/30 px-2 py-0.5 text-[10px] text-amber-400"
                title={error}
              >
                <RotateCcwIcon className="size-3" />
                Retry
              </button>
            ) : (
              <button
                onClick={goLive}
                disabled={waiting || phase === "idle"}
                className="rounded bg-primary px-2 py-0.5 text-[9px] font-bold tracking-wide text-primary-foreground uppercase transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {waiting ? "Waiting…" : "Go Live"}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="overflow-hidden rounded ring-1 ring-blue-500/15">
        <CanvasVerse theme={theme} verse={verse} className="w-full" />
      </div>
    </div>
  )
}
