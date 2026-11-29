import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Wand2Icon, Undo2Icon } from "lucide-react"
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
  DrawerFooter,
} from "@/components/ui/drawer"
import { Button } from "@/components/ui/button"
import { useSongStore, useQueueStore } from "@/stores"
import type { LineMode, Song, SongStanza } from "@/types"
import { SourceBadge } from "@/components/songs/source-badge"
import { tidySong } from "@/lib/song-tidy"

const LINE_MODES: { value: LineMode; label: string }[] = [
  { value: "line", label: "Line" },
  { value: "stanza-pair", label: "Pair" },
  { value: "stanza-full", label: "Full" },
]

export function SongDetailDrawer({
  songId,
  onClose,
}: {
  songId: string | null
  onClose: () => void
}) {
  const song = useSongStore((s) =>
    songId ? s.songs.find((x) => x.id === songId) : undefined,
  )
  const setAutoChorus = useSongStore((s) => s.setAutoChorus)
  const setLineMode = useSongStore((s) => s.setLineMode)
  const deleteSong = useSongStore((s) => s.deleteSong)

  const saveSong = useSongStore((s) => s.saveSong)

  const enqueueSong = useQueueStore((s) => s.enqueueSong)
  const enqueueSongStanza = useQueueStore((s) => s.enqueueSongStanza)
  const presentSongLive = useQueueStore((s) => s.presentSongLive)

  const [aggressive, setAggressive] = useState(false)
  const undoSnapshot = useRef<{ songId: string; stanzas: SongStanza[]; chorus: SongStanza | null } | null>(null)
  const [canUndo, setCanUndo] = useState(false)
  const [previousSongId, setPreviousSongId] = useState(songId)
  if (previousSongId !== songId) {
    setPreviousSongId(songId)
    setCanUndo(false)
  }

  useEffect(() => {
    undoSnapshot.current = null
  }, [songId])

  // If a drawer is open with a songId that no longer resolves (deleted
  // mid-interaction by another client/sync), close ourselves.
  useEffect(() => {
    if (songId && !song) onClose()
  }, [songId, song, onClose])

  if (songId === null) return null
  if (!song) return null

  const canDelete = song.source !== "ghs"

  async function handleDelete() {
    if (!song) return
    const label = song.number !== null ? `Hymn ${song.number}` : song.title
    if (!window.confirm(`Delete "${label}"? This cannot be undone.`)) return
    await deleteSong(song.id)
    onClose()
  }

  async function handleTidy() {
    if (!song) return
    const result = tidySong(song, { aggressive })
    if (result.splits === 0) {
      toast(aggressive ? "No commas or sentences to split." : "No sentence breaks found. Try Aggressive.")
      return
    }
    undoSnapshot.current = { songId: song.id, stanzas: song.stanzas, chorus: song.chorus }
    const updated: Song = { ...song, stanzas: result.stanzas, chorus: result.chorus }
    await saveSong(updated)
    setCanUndo(true)
    toast.success(`Split ${result.splits} line${result.splits === 1 ? "" : "s"}.`)
  }

  async function handleUndo() {
    if (!song || !undoSnapshot.current || undoSnapshot.current.songId !== song.id) return
    const snap = undoSnapshot.current
    const restored: Song = { ...song, stanzas: snap.stanzas, chorus: snap.chorus }
    await saveSong(restored)
    undoSnapshot.current = null
    setCanUndo(false)
    toast("Restored.")
  }

  function renderStanza(
    stanza: SongStanza,
    label: string,
    isChorus: boolean,
  ) {
    return (
      <div
        key={`${stanza.id}-${label}`}
        className={
          isChorus
            ? "rounded-md border border-primary/30 bg-primary/5 p-3"
            : "rounded-md border border-border bg-background p-3"
        }
      >
        <div className="mb-2 flex items-center justify-between">
          <span
            className={
              isChorus
                ? "text-xs font-semibold uppercase tracking-wide text-primary"
                : "text-xs font-semibold uppercase tracking-wide text-muted-foreground"
            }
          >
            {label}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Add ${label} to queue`}
            onClick={() => enqueueSongStanza(song!.id, stanza.id)}
          >
            +
          </Button>
        </div>
        <div className="space-y-0.5 text-sm leading-relaxed">
          {stanza.lines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <Drawer open={!!songId} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent className="left-1/2 right-auto max-h-[55vh] w-full max-w-2xl -translate-x-1/2">
        <DrawerHeader>
          <DrawerTitle>
            <span className="mr-2 inline-flex align-middle">
              <SourceBadge source={song.source} />
            </span>
            {song.number !== null ? `${song.number}. ` : ""}
            {song.title}
          </DrawerTitle>
          {song.author ? (
            <DrawerDescription>{song.author}</DrawerDescription>
          ) : null}
          {(song.tune || song.meter || song.scriptureRef) && (
            <p className="text-xs text-muted-foreground">
              {[
                song.tune && `Tune: ${song.tune}`,
                song.meter && `Meter: ${song.meter}`,
                song.scriptureRef && `Ref: ${song.scriptureRef}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
        </DrawerHeader>

        <div className="flex-1 space-y-5 overflow-y-auto px-4 pb-2">
          {/* Settings */}
          <div className="space-y-3 rounded-md border border-border bg-muted/30 p-3">
            <div className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">
                Line mode
              </span>
              <div className="flex gap-1">
                {LINE_MODES.map((opt) => (
                  <Button
                    key={opt.value}
                    size="sm"
                    variant={
                      song.lineMode === opt.value ? "default" : "outline"
                    }
                    onClick={() => setLineMode(song.id, opt.value)}
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={song.autoChorus}
                onChange={(e) => setAutoChorus(song.id, e.target.checked)}
                className="rounded"
                disabled={!song.chorus}
              />
              <span className="font-medium">Auto-insert chorus</span>
              {!song.chorus ? (
                <span className="text-xs text-muted-foreground">
                  (no chorus)
                </span>
              ) : null}
            </label>

            <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
              <Button size="sm" variant="outline" onClick={handleTidy} className="gap-1.5">
                <Wand2Icon className="size-3" />
                Tidy lines
              </Button>
              <label className="flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={aggressive}
                  onChange={(e) => setAggressive(e.target.checked)}
                  className="rounded"
                />
                Aggressive
              </label>
              {canUndo ? (
                <Button size="sm" variant="ghost" onClick={handleUndo} className="gap-1.5">
                  <Undo2Icon className="size-3" />
                  Undo
                </Button>
              ) : null}
            </div>
          </div>

          {/* Stanzas */}
          <div className="space-y-2">
            {song.stanzas.map((stanza, idx) =>
              renderStanza(stanza, `V${idx + 1}`, false),
            )}
            {song.chorus
              ? renderStanza(song.chorus, "CH", true)
              : null}
          </div>
        </div>

        <DrawerFooter>
          <div className="flex gap-2">
            <Button
              variant="default"
              className="flex-1"
              onClick={() => {
                presentSongLive(song.id)
                onClose()
              }}
            >
              Go Live
            </Button>
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => {
                enqueueSong(song.id)
                onClose()
              }}
            >
              Add to queue
            </Button>
          </div>
          {canDelete ? (
            <Button variant="destructive" onClick={handleDelete}>
              Delete
            </Button>
          ) : null}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
