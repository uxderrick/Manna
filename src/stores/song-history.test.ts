import { beforeEach, expect, it } from "vitest"
import { mergeSongMatches, useSongMatchStore } from "./song-match-store"
const song = (songId: string, score = 0.8) => ({
  songId,
  score,
  stanza: 1,
  line: "A remembered line",
})
beforeEach(() => useSongMatchStore.getState().clear())
it("retains expired detections beyond idle and beyond three songs without making them current", () => {
  const s = useSongMatchStore.getState()
  for (let i = 0; i < 6; i++)
    s.receive(
      { source: "lyrics", matches: [song(String(i))], confident: true },
      i * 10000
    )
  s.expire(60000)
  s.putAside()
  expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  expect(useSongMatchStore.getState().earlier.map((m) => m.songId)).toEqual([
    "5",
    "4",
    "3",
    "2",
    "1",
    "0",
  ])
})
it("keeps one strongest result per song and both sources without promoting history", () => {
  const s = useSongMatchStore.getState()
  s.receive(
    { source: "lyrics", matches: [song("a", 0.9)], confident: true },
    1000
  )
  s.receive(
    {
      source: "sound",
      matches: [{ ...song("a", 0.6), line: null, stanza: null }],
      confident: false,
    },
    2000
  )
  s.receive(
    { source: "lyrics", matches: [song("a", 0.4)], confident: false },
    3000
  )
  s.expire(15000)
  expect(useSongMatchStore.getState().earlier).toHaveLength(1)
  expect(useSongMatchStore.getState().earlier[0]).toMatchObject({
    score: 0.9,
    line: "A remembered line",
    sources: ["lyrics", "sound"],
  })
  s.receive(
    { source: "lyrics", matches: [song("b", 0.4)], confident: false },
    16000
  )
  expect(
    mergeSongMatches(useSongMatchStore.getState().bySource).map((m) => m.songId)
  ).toEqual(["b"])
  s.clear()
  expect(useSongMatchStore.getState().earlier).toEqual([])
})
it("does not archive weak invisible suggestions or refresh history from repeated interim words", () => {
  const s = useSongMatchStore.getState()
  s.receive(
    { source: "lyrics", matches: [song("weak", 0.2)], confident: false },
    1000
  )
  expect(useSongMatchStore.getState().earlier).toEqual([])
  s.receive(
    {
      source: "lyrics",
      matches: [song("a")],
      confident: false,
      evidence: "same words",
    },
    2000
  )
  s.receive(
    {
      source: "lyrics",
      matches: [song("a")],
      confident: false,
      evidence: "same words",
    },
    12000
  )
  expect(useSongMatchStore.getState().earlier[0].updatedAt).toBe(2000)
  expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
})
