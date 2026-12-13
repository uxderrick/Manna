import { installPreparedTake } from "@/lib/preview-preparation"
// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { QueuePanel } from "./queue-panel"
import { SongMatches } from "./song-matches"
import { SongMatchCard } from "./song-matches/(components)/song-match-card"
import { useQueueStore } from "@/stores/queue-store"
import { useSongStore } from "@/stores/song-store"
import {
  useSongMatchStore,
  type MergedSongMatch,
} from "@/stores/song-match-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { Song } from "@/types"
const native = vi.hoisted(() => ({ invoke: vi.fn().mockResolvedValue(true) }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: native.invoke,
  convertFileSrc: (s: string) => s,
}))
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
  emitTo: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn().mockResolvedValue(() => {}),
}))
const song = {
  id: "test-song",
  source: "custom",
  title: "Test song",
  stanzas: [
    {
      id: "v1",
      kind: "verse",
      lines: Array.from({ length: 30 }, (_, i) => `Line ${i}`),
    },
  ],
  chorus: null,
  autoChorus: false,
  lineMode: "line",
  createdAt: 0,
} as Song
const match: MergedSongMatch = {
  songId: song.id,
  score: 0.9,
  sources: ["lyrics"],
  confident: true,
  stanza: 0,
  line: "Line 24",
  updatedAt: 1,
  confirmedAt: 1,
  confirmedBy: ["lyrics"],
}
let root: Root, container: HTMLDivElement
let frames: FrameRequestCallback[], scrolled: HTMLElement[]
beforeEach(() => {
  installPreparedTake((commit) => commit())
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  frames = []
  scrolled = []
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frames.push(fn)
    return frames.length
  })
  vi.stubGlobal("cancelAnimationFrame", vi.fn())
  HTMLElement.prototype.scrollIntoView = function () {
    scrolled.push(this)
  }
  useQueueStore.setState({ items: [], activeIndex: null, revealItemId: null })
  useSongStore.setState({ songs: [song] })
  useSongMatchStore.getState().clear()
  useSongMatchStore.setState({
    status: {
      enabled: true,
      lyricsSongs: 1,
      sound: true,
      soundNote: null,
      soundSongs: 1,
      gate: true,
      gateNote: null,
    },
  })
  native.invoke.mockClear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  installPreparedTake(null)
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
async function flushFrames() {
  await act(async () => {
    while (frames.length) frames.shift()!(0)
  })
}
it("Go Live presents and scrolls to the detected line, not the song header", async () => {
  await act(async () =>
    root.render(
      <>
        <QueuePanel />
        <SongMatchCard match={match} />
      </>
    )
  )
  await flushFrames()
  await act(async () => {
    Array.from(container.querySelectorAll("button"))
      .find((b) => b.textContent?.trim() === "Go Live")!
      .click()
  })
  await flushFrames()
  const q = useQueueStore.getState()
  expect(q.items[q.activeIndex!]).toMatchObject({ text: "Line 24" })
  expect(useBroadcastStore.getState().liveVerse?.segments[0].text).toBe(
    "Line 24"
  )
  expect(scrolled.at(-1)?.textContent).toContain("Line 24")
  expect(scrolled.at(-1)?.dataset.queueActive).toBe("true")
})
it("an imported arrangement goes live at the detected stanza without inserting extra choruses", async () => {
  const imported: Song = {
    ...song,
    id: "import-library-openlp-1",
    source: "openlp",
    lineMode: "stanza-pair",
    stanzas: ["Opening chorus", "First verse", "Second verse", "Opening chorus"].map((line, i) => ({
      id: `v${i + 1}`, kind: "verse", lines: [line],
    })),
  }
  useSongStore.setState({ songs: [imported] })
  await act(async () => root.render(<><QueuePanel /><SongMatchCard match={{
    ...match, songId: imported.id, stanza: 2, line: "Second verse",
  }} /></>))
  await act(async () => {
    Array.from(container.querySelectorAll("button"))
      .find((b) => b.textContent?.trim() === "Go Live")!.click()
  })
  await flushFrames()
  const queue = useQueueStore.getState()
  expect(queue.items.map((item) => item.kind === "song-stanza" ? item.text : null)).toEqual([
    "Opening chorus", "First verse", "Second verse", "Opening chorus",
  ])
  expect(queue.activeIndex).toBe(2)
  expect(scrolled.at(-1)?.textContent).toContain("Second verse")
  expect(useBroadcastStore.getState().liveVerse?.segments[0].text).toBe("Second verse")
})

it("a historical selection does not learn unrelated audio as that old song", async () => {
  await act(async () => root.render(<SongMatchCard match={match} earlier />))
  await act(async () => {
    Array.from(container.querySelectorAll("button"))
      .find((b) => b.textContent?.trim() === "Go Live")!
      .click()
  })
  expect(
    native.invoke.mock.calls.some(([cmd]) => cmd === "confirm_detected_song")
  ).toBe(false)
  expect(useQueueStore.getState().activeIndex).toBe(24)
})
it("adding without Go Live still scrolls to the new group header", async () => {
  await act(async () => root.render(<QueuePanel />))
  await act(async () => useQueueStore.getState().enqueueSong(song.id))
  await flushFrames()
  expect(scrolled.at(-1)?.dataset.newestGroup).toBe("true")
  expect(useQueueStore.getState().activeIndex).toBeNull()
})

it("renders expired history without a current match or a Likely badge, and lets the operator clear it", async () => {
  const state = useSongMatchStore.getState()
  state.receive(
    {
      source: "lyrics",
      matches: [{ songId: song.id, score: 0.9, stanza: 0, line: "Line 24" }],
      confident: true,
    },
    1000
  )
  state.expire(10000)
  await act(async () => root.render(<SongMatches />))
  expect(container.textContent).toContain("Recent detections")
  expect(container.textContent).toContain("Line 24")
  expect(container.textContent).not.toContain("Likely")
  expect(useSongMatchStore.getState().bySource).toEqual({})
  await act(async () => state.clear())
  expect(container.textContent).not.toContain("Line 24")
})

it("reveals a detected line when Go Live appends the same song to a collapsed group", async () => {
  await act(async () =>
    root.render(
      <>
        <QueuePanel />
        <SongMatchCard match={match} />
      </>
    )
  )
  await act(async () => useQueueStore.getState().enqueueSong(song.id))
  await flushFrames()
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[data-newest-group="true"] > button')!
      .click()
  )
  scrolled = []
  await act(async () =>
    Array.from(container.querySelectorAll("button"))
      .find((b) => b.textContent?.trim() === "Go Live")!
      .click()
  )
  await flushFrames()
  expect(useQueueStore.getState().activeIndex).toBe(54)
  expect(scrolled.at(-1)?.textContent).toContain("Line 24")
  expect(scrolled.at(-1)?.dataset.queueActive).toBe("true")
})

it("reveals a one-slide song without a group header", async () => {
  useSongStore.setState({
    songs: [
      { ...song, stanzas: [{ id: "v1", kind: "verse", lines: ["Only line"] }] },
    ],
  })
  await act(async () => root.render(<QueuePanel />))
  await act(async () => useQueueStore.getState().presentSongLive(song.id))
  await flushFrames()
  expect(scrolled.at(-1)?.textContent).toContain("Only line")
})

it("does not take over queue scrolling when the active slide advances automatically", async () => {
  await act(async () => root.render(<QueuePanel />))
  await act(async () => useQueueStore.getState().presentSongLive(song.id, 24))
  await flushFrames()
  scrolled = []
  await act(async () => useQueueStore.getState().setActive(25))
  await flushFrames()
  expect(scrolled).toEqual([])
})
