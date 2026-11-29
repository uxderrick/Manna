import { beforeEach, describe, expect, it, vi } from "vitest"
import { invoke } from "@tauri-apps/api/core"
import type { Verse } from "@/types"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { deriveLiveVerse, retranslateBroadcastVerses } from "./use-broadcast"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }))

const mockedInvoke = vi.mocked(invoke)

const sampleVerse: Verse = {
  id: 1,
  translation_id: 1,
  book_number: 1,
  book_name: "Genesis",
  book_abbreviation: "Gen",
  chapter: 1,
  verse: 2,
  text: "The earth was without form and void.",
}

beforeEach(() => {
  mockedInvoke.mockReset()
  useBibleStore.setState({
    books: [
      {
        id: 43,
        translation_id: 1,
        book_number: 1,
        name: "Genesis",
        abbreviation: "Gen",
        testament: "OT",
      },
    ],
  })
  useBroadcastStore.setState({
    liveVerse: {
      reference: "Genesis 1:1 (KJV)",
      segments: [{ text: "Old live", verseNumber: 1 }],
    },
    previewVerse: {
      reference: "Genesis 1:2 (KJV)",
      segments: [{ text: "Old preview", verseNumber: 2 }],
    },
    history: [],
  })
})

describe("deriveLiveVerse", () => {
  it("returns null when live output is off", () => {
    const result = deriveLiveVerse({
      isLive: false,
      selectedVerse: sampleVerse,
      translation: "NKJV",
    })

    expect(result).toBeNull()
  })

  it("returns verse render data when live output is on", () => {
    const result = deriveLiveVerse({
      isLive: true,
      selectedVerse: sampleVerse,
      translation: "NKJV",
    })

    expect(result).toEqual(
      expect.objectContaining({
        reference: "Genesis 1:2 (NKJV)",
      })
    )
  })
})

describe("retranslateBroadcastVerses", () => {
  it("commits a successful preview when the sibling live fetch rejects", async () => {
    const onFailure = vi.fn()
    mockedInvoke.mockImplementation(async (_command, args) => {
      const input = args as { verse: number }
      if (input.verse === 1) throw new Error("live unavailable")
      return {
        ...sampleVerse,
        id: 22,
        translation_id: 2,
        text: "Translated preview",
      }
    })

    await expect(
      retranslateBroadcastVerses(2, "NIV", { onFailure })
    ).resolves.toBeUndefined()

    expect(useBroadcastStore.getState().liveVerse).toMatchObject({
      segments: [{ text: "Old live" }],
    })
    expect(useBroadcastStore.getState().previewVerse).toMatchObject({
      reference: "Genesis 1:2 (NIV)",
      segments: [{ text: "Translated preview" }],
    })
    expect(onFailure).toHaveBeenCalledOnce()
  })
})
