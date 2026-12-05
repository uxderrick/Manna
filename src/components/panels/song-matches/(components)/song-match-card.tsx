import { invoke } from "@tauri-apps/api/core"
import { toast } from "sonner"
import { PlayIcon, PlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ConfidenceDot } from "@/components/ui/confidence-dot"
import { expandSong } from "@/lib/song-expand"
import { positionStanzas, slideFor } from "@/lib/song-follow"
import type { QueueItem, Song } from "@/types"
import { useQueueStore, useSongStore } from "@/stores"
import { useSongMatchStore, type MergedSongMatch, type SongMatchSource } from "@/stores/song-match-store"

const SOURCE_STYLE: Record<SongMatchSource, { className: string; label: string; title: string }> = {
  lyrics: { className: "bg-blue-500/15 text-blue-600", label: "Lyrics", title: "Matched from the words being sung" },
  sound: { className: "bg-amber-500/15 text-amber-600", label: "Sound", title: "Matched from the music itself" },
}

export function SongMatchCard({ match, earlier = false }: { match: MergedSongMatch; earlier?: boolean }) {
  const song = useSongStore((s) => s.songs.find((x) => x.id === match.songId))
  const presentSongLive = useQueueStore((s) => s.presentSongLive)
  const enqueueSong = useQueueStore((s) => s.enqueueSong)
  const soundOn = useSongMatchStore((s) => s.status?.sound ?? false)
  if (!song) return null

  const goLive = () => {
    presentSongLive(song.id, startSlide(song, match))
    // Only a current detection can label the next audio capture.
    // A historical selection may be unrelated to what is being sung now.
    if (soundOn && !earlier) {
      const notice = toast.loading("Learning current song (10 seconds)…")
      void invoke<boolean>("confirm_detected_song", { songId: song.id })
        .then((saved) => {
          if (saved) toast.success("Sound reference saved", { id: notice })
          else toast.info("No reference saved. Keep singing while learning the current song.", { id: notice })
        })
        .catch((error: unknown) => {
          toast.error(`Could not save sound reference: ${String(error)}`, { id: notice })
        })
    }
  }

  return (
    <div className="p-1.5">
      <div
        onDoubleClick={goLive}
        title="Double-click to go live"
        className={`select-none rounded-xl border p-3 transition-colors hover:border-primary/40 ${earlier ? "border-border bg-surface-elevated opacity-60 hover:opacity-100" : match.confident ? "border-primary/50 bg-primary/5" : "border-border bg-surface-elevated"}`}
      >
        <div className="flex items-center gap-2">
          <ConfidenceDot confidence={match.confident ? 0.95 : Math.min(0.79, 0.4 + match.score)} />
          {match.sources.map((source) => (
            <span
              key={source}
              title={SOURCE_STYLE[source].title}
              className={`rounded px-1.5 py-0.5 text-[0.5625rem] font-medium uppercase tracking-wider ${SOURCE_STYLE[source].className}`}
            >
              {SOURCE_STYLE[source].label}
            </span>
          ))}
          <span className="min-w-0 truncate text-sm font-semibold text-foreground">{song.title}</span>
          <span className="text-[0.625rem] tabular-nums text-muted-foreground">{Math.round(match.score * 100)}%</span>
          {match.confident && !earlier && (
            <span className="ml-auto rounded-full bg-primary px-1.5 py-0.5 text-[0.5625rem] font-semibold uppercase tracking-wider text-primary-foreground">
              Likely
            </span>
          )}
        </div>
        {match.line && (
          <p className="mt-1 line-clamp-2 font-serif text-sm leading-relaxed text-muted-foreground">{match.line}</p>
        )}
        <div className="mt-2 flex gap-1.5">
          <Button
            size="xs"
            className="gap-1 rounded-full px-2.5 text-[10px]"
            onClick={(e) => {
              e.stopPropagation()
              goLive()
            }}
          >
            <PlayIcon className="size-2.5" />
            Go Live
          </Button>
          <Button
            variant="outline"
            size="xs"
            className="gap-1 rounded-full px-2.5 text-[10px]"
            onClick={(e) => {
              e.stopPropagation()
              enqueueSong(song.id)
            }}
          >
            <PlusIcon className="size-2.5" />
            Add to Queue
          </Button>
        </div>
      </div>
    </div>
  )
}

/** The slide of `song` the match points at (its stanza and line), from the song's start. */
function startSlide(song: Song, match: MergedSongMatch): number {
  if (match.stanza === null) return 0
  const stanza = positionStanzas(song)[match.stanza]
  if (!stanza) return 0
  const line = Math.max(0, stanza.lines.indexOf(match.line ?? ""))
  // The song's slides as presenting it will queue them.
  const slides = expandSong(song).map(
    (e, i) => ({ kind: "song-stanza", id: String(i), songId: song.id, stanzaId: e.stanzaRefId, expandedIndex: i }) as QueueItem,
  )
  return slideFor(slides, 0, song, { stanza: match.stanza, line }, false) ?? 0
}
