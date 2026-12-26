import { expect, it } from "vitest"
import { findAdjacentBibleVerse } from "./broadcast-navigation"
import { chapterSelection, scriptureReference, verseLabel } from "./passage"
import type { Verse } from "@/types"

const first: Verse = {
  id: -1, translation_id: 10, book_name: "Matthew", book_abbreviation: "Mt",
  book_number: 40, chapter: 1, verse: 2, text: "first",
  passage: { verse_start: 2, verse_end: 6, end_part: "a" },
}
const second = {
  ...first, id: -2, verse: 6, text: "second",
  passage: { verse_start: 6, verse_end: 11, start_part: "b" },
}

it("distinguishes a chapter row from a request for both halves", () => {
  expect(scriptureReference(first)).toBe("Matthew 1:2–6a")
  expect(verseLabel(second)).toBe("6b–11")
  const combined = chapterSelection([first, second], 6)
  expect(combined).toMatchObject({ verse: 6, text: "first\nsecond" })
  expect(verseLabel(combined!)).toBe("2–11")
  expect(chapterSelection([first, second], 12)).toBeUndefined()
})

it("steps across split boundaries and skips the rest of a combined passage", async () => {
  const args = {
    bookNumber: 40, chapter: 1, maxChapter: 28, verse: 6,
    fetchChapter: async () => [first, second],
    fetchVerse: async ({ verse }: { verse: number }) => ({ ...first, verse }),
  }
  const step = (v: Verse, direction: -1 | 1) =>
    findAdjacentBibleVerse({ ...args, direction, passage: v.passage })
  expect(await step(first, 1)).toBe(second)
  expect(await step(second, -1)).toBe(first)
  expect((await step(second, 1))?.verse).toBe(12)
  expect((await step(first, -1))?.verse).toBe(1)
})
