import { installPreparedTake } from "@/lib/preview-preparation"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { applySongPosition } from "./use-song-follow"
import { songStanzaToRenderData } from "@/lib/song-to-render"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useQueueStore } from "@/stores/queue-store"
import { useSongStore } from "@/stores/song-store"
import { useSongMatchStore } from "@/stores/song-match-store"
import type { QueueItem, Song } from "@/types"
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(true),
  convertFileSrc: (s: string) => s,
}))
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
}))
const song = {
  id: "s",
  source: "custom",
  number: null,
  title: "Test",
  author: null,
  stanzas: [
    { id: "v1", kind: "verse", lines: ["First"] },
    { id: "v2", kind: "verse", lines: ["Next"] },
  ],
  chorus: null,
  autoChorus: false,
  lineMode: "stanza-full",
  createdAt: 0,
  tune: null,
  meter: null,
  scriptureRef: null,
  category: null,
} as Song
const items: QueueItem[] = song.stanzas.map((s, i) => ({
  kind: "song-stanza",
  id: `q${i}`,
  songId: song.id,
  stanzaId: s.id,
  expandedIndex: i,
  text: s.lines[0],
  reference: "Test",
  source: "manual",
  added_at: 0,
}))
const position = {
  songId: "s",
  stanza: 1,
  line: 0,
  lines: 1,
  score: 1,
  confident: true,
}
beforeEach(() => {
  installPreparedTake((commit) => commit())
  useSongStore.setState({ songs: [song] })
  useQueueStore.setState({ items, activeIndex: 0 })
  useSongMatchStore.setState({
    follow: "auto",
    position: null,
    suggestion: null,
  })
  useBroadcastStore.setState({
    isLive: true,
    outputHidden: false,
    blankLogo: false,
    fullscreenImage: null,
    liveNotes: null,
    liveVerse: songStanzaToRenderData(
      items[0] as Extract<QueueItem, { kind: "song-stanza" }>,
      song
    ),
    previewVerse: null,
  })
})
it("advances a song that is actually live", () => {
  applySongPosition(position, { manualAt: 0, previousTarget: null })
  expect(useQueueStore.getState().activeIndex).toBe(1)
  expect(useBroadcastStore.getState().liveVerse?.segments[0].text).toBe("Next")
})
it.each([
  "logo",
  "image",
  "notes",
  "hidden",
  "stopped",
  "scripture",
  "different-queue-item",
])("leaves manual %s output untouched", (kind) => {
  if (kind === "logo") useBroadcastStore.getState().setBlankLogo(true)
  if (kind === "image")
    useBroadcastStore
      .getState()
      .setFullscreenImage({ url: "/manual.png", label: "Manual" })
  if (kind === "notes")
    useBroadcastStore.setState({
      liveVerse: null,
      liveNotes: {
        planItemId: 1,
        title: "Notes",
        bullets: [{ id: 1, markdown: "Manual" }],
      },
    })
  if (kind === "hidden") useBroadcastStore.getState().setLive(false)
  if (kind === "stopped") useBroadcastStore.getState().clearScreen()
  if (kind === "scripture")
    useBroadcastStore
      .getState()
      .setLiveVerse({ reference: "John 3:16", segments: [{ text: "Manual" }] })
  if (kind === "different-queue-item")
    useQueueStore.setState({ activeIndex: 1 })
  const before = useBroadcastStore.getState()
  applySongPosition(
    { ...position, stanza: 0 },
    { manualAt: 0, previousTarget: 0 }
  )
  const after = useBroadcastStore.getState()
  expect(useSongMatchStore.getState().position).toBeNull()
  expect(after.liveVerse).toBe(before.liveVerse)
  expect(after.fullscreenImage).toBe(before.fullscreenImage)
  expect(after.blankLogo).toBe(before.blankLogo)
  expect(after.liveNotes).toBe(before.liveNotes)
  expect(after.isLive).toBe(before.isLive)
  expect(after.outputHidden).toBe(before.outputHidden)
})

afterEach(() => installPreparedTake(null))
