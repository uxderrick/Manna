import type { Verse } from "@/types"

type Location = Pick<Verse, "chapter" | "book_name" | "verse" | "passage">

export function verseLabel({ verse, passage }: Pick<Location, "verse" | "passage">) {
  if (!passage) return verse
  const { verse_start, verse_end, start_part, end_part, alternate_ending } = passage
  const range = `${verse_start}${start_part ?? ""}–${verse_end}${end_part ?? ""}`
  return alternate_ending ? `${range} (alternate ending)` : range
}

export function scriptureReference(v: Location) {
  return `${v.book_name} ${v.chapter}:${verseLabel(v)}`
}

export function chapterSelection(rows: Verse[], requested: number) {
  const hits = rows.filter(v => v.passage
    ? v.passage.verse_start <= requested && requested <= v.passage.verse_end
    : v.verse === requested)
  const first = hits[0]
  if (!first?.passage) return first
  const last = hits.at(-1)?.passage ?? first.passage
  return {
    ...first,
    verse: requested,
    passage: { ...first.passage, verse_end: last.verse_end, end_part: last.end_part },
    text: hits.map(v => v.text).join("\n"),
  }
}
