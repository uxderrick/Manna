import { beforeEach, describe, expect, it } from "vitest"
import { mergeSongMatches, useSongMatchStore } from "./song-match-store"

const item = (songId: string, score: number, extra: Partial<{ stanza: number; line: string }> = {}) => ({
  songId,
  score,
  stanza: extra.stanza ?? null,
  line: extra.line ?? null,
})

describe("song match store", () => {
  beforeEach(() => useSongMatchStore.getState().clear())

  it("keeps confirmed matches through a brief empty result", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", 0.6)], confident: true }, 1)
    s.receive({ source: "lyrics", matches: [], confident: false }, 2)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0].songId).toBe("a")
  })

  it("does not downgrade a confirmed match on an interim update", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", 0.9)], confident: true }, 1000)
    s.receive({ source: "lyrics", matches: [item("a", 0.25)], confident: false }, 2000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]).toMatchObject({ songId: "a", confident: true, score: 0.9 })
  })

  it("does not replace a confirmed song with a weak new suggestion", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", 0.9)], confident: true }, 1000)
    s.receive({ source: "lyrics", matches: [item("b", 0.25)], confident: false }, 2000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource).map((m) => m.songId)).toEqual(["a"])
  })

  it("expires stale sound results when fresh lyrics arrive", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "sound", matches: [item("a", 0.95)], confident: true }, 1000)
    s.receive({ source: "lyrics", matches: [item("b", 0.7)], confident: false }, 10000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource).map((m) => m.songId)).toEqual(["b"])
  })

  it("lets a fresh confirmed song replace an older match supported by both sources", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "sound", matches: [item("a", 0.9)], confident: true }, 1000)
    s.receive({ source: "lyrics", matches: [item("a", 0.8)], confident: true }, 1100)
    s.receive({ source: "lyrics", matches: [item("b", 0.85)], confident: true }, 2000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0].songId).toBe("b")
  })

  it("does not renew an old confirmation with weak interim updates", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", 0.9)], confident: true }, 1000)
    s.receive({ source: "lyrics", matches: [item("b", 0.4)], confident: false }, 5000)
    s.receive({ source: "lyrics", matches: [item("b", 0.35)], confident: false }, 10000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource).map((m) => m.songId)).toEqual(["b"])
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0].confident).toBe(false)
  })

  it("clears stale matches even when later results are empty", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", 0.9)], confident: true }, 1000)
    s.receive({ source: "lyrics", matches: [], confident: false }, 10000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })

  it("expires a sound result without receiving another detection", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "sound", matches: [item("a", 0.9)], confident: true }, 1000)
    s.expire(10000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })

  it("does not reorder unconfirmed suggestions just because a weaker result is newer", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", 0.7)], confident: false }, 1000)
    s.receive({ source: "sound", matches: [item("b", 0.25)], confident: false }, 2000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0].songId).toBe("a")
  })

  it("keeps a useful unconfirmed suggestion through a short unclear line", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", 0.6)], confident: false }, 1000)
    s.receive({ source: "lyrics", matches: [], confident: false }, 2000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0].songId).toBe("a")
    s.expire(6500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })

  it("does not show weak unrelated suggestions", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", 0.25)], confident: false }, 1000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })

  it("does not let a weaker short-lived suggestion displace a useful one", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", 0.6)], confident: false }, 1000)
    s.receive({ source: "lyrics", matches: [item("b", 0.4)], confident: false }, 2000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0].songId).toBe("a")
    s.receive({ source: "lyrics", matches: [item("b", 0.8)], confident: false }, 2500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0].songId).toBe("b")
  })

  it("keeps fresh confirmed lyrics above a conflicting sound result", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("words", 0.9)], confident: true }, 1000)
    s.receive({ source: "sound", matches: [item("audio", 0.95)], confident: true }, 2000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0].songId).toBe("words")
    s.expire(9500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0].songId).toBe("audio")
  })

  it("does not promote a manually kept secondary match to confirmed", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", .9), item("manual", .4)], confident: true }, 1000)
    s.putAside("manual")
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]).toMatchObject({ songId: "manual", confident: false })
  })

  it("renews a confirmed song only when new supporting words arrive", () => {
    const s = useSongMatchStore.getState()
    const line = (text: string, at: number, score = .95) => s.receive({ source: "lyrics", matches: [item("a", score, { line: text })], evidence: text, confident: false }, at)
    s.receive({ source: "lyrics", matches: [item("a", .9, { line: "first line" })], evidence: "first line", confident: true }, 1000)
    line("second line", 7000)
    s.receive({ source: "sound", matches: [item("b", .8)], confident: true }, 9000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]).toMatchObject({ songId: "a", confident: true })
    line("second line", 14000)
    s.expire(15500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource).find((m) => m.songId === "a")?.confident ?? false).toBe(false)
  })

  it("does not renew confidence from weak or unrelated interim words", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", .9, { line: "first" })], confident: true }, 1000)
    s.receive({ source: "lyrics", matches: [item("a", .4, { line: "different" })], confident: false }, 7000)
    s.expire(9500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]?.confident ?? false).toBe(false)
  })

  it("merges lyrics and sound per song, confident first", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("b", 0.4), item("a", 0.25, { stanza: 1, line: "Then sings my soul" })], confident: false }, 1)
    s.receive({ source: "sound", matches: [item("a", 0.5)], confident: true }, 2)
    const merged = mergeSongMatches(useSongMatchStore.getState().bySource)
    expect(merged.map((m) => m.songId)).toEqual(["a", "b"])
    expect(merged[0]).toMatchObject({ sources: ["lyrics", "sound"], confident: true, score: 0.5, stanza: 1, line: "Then sings my soul" })
  })

  it("puts the last song aside when singing stops", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("silent-night", 0.54), item("other", 0.4)], confident: true }, 1)
    s.putAside()
    let state = useSongMatchStore.getState()
    expect(mergeSongMatches(state.bySource)).toEqual([])
    expect(state.earlier.map((m) => m.songId)).toEqual(["silent-night", "other"])
    // The next song pushes older ones down; nothing to put aside twice.
    s.receive({ source: "lyrics", matches: [item("no-one-like-the-lord", 0.52)], confident: true }, 2)
    s.putAside()
    s.putAside()
    state = useSongMatchStore.getState()
    expect(state.earlier.map((m) => m.songId)).toEqual(["no-one-like-the-lord", "silent-night", "other"])
  })

  it("keeps the song on screen current when singing stops", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("live", 0.6), item("other", 0.4)], confident: true }, 1)
    s.putAside("live")
    const state = useSongMatchStore.getState()
    expect(mergeSongMatches(state.bySource).map((m) => m.songId)).toEqual(["live"])
    expect(state.earlier.map((m) => m.songId)).toEqual(["live", "other"])
  })
})

// Relative timing and scores from the two recorded transitions; IDs are anonymous.
describe("previous-song transition holds", () => {
  beforeEach(() => useSongMatchStore.getState().clear())
  it.each([
    { score: .7494611, updates: [[3002, null, 0], [3259, null, 0], [4527, null, 0], [5817, "other", .35624298], [6834, null, 0], [8191, null, 0]], sample: 8792 },
    { score: .875, updates: [[2014, "other", .23848571], [3334, "other", .23848571], [4912, "other", .312591], [5605, null, 0], [6624, null, 0], [7910, "next", .25]], sample: 8608 },
  ])("retires the old song after sustained unsupported lyric results ($score)", ({ score, updates, sample }) => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "lyrics", matches: [item("old", score)], confident: true }, 1000)
    for (const [at, song, value] of updates) store.receive({
      source: "lyrics", matches: song ? [item(String(song), Number(value))] : [], confident: false,
    }, Number(at))
    store.expire(sample)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource).some((m) => m.songId === "old")).toBe(false)
  })

  it("keeps a confirmation across a short unclear passage and resets that passage on support", () => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "lyrics", matches: [item("old", .9)], confident: true }, 1000)
    store.receive({ source: "lyrics", matches: [], confident: false }, 2000)
    store.receive({ source: "lyrics", matches: [], confident: false }, 5500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]?.songId).toBe("old")
    store.receive({ source: "lyrics", matches: [item("old", .8)], confident: false, evidence: "new supporting words" }, 5600)
    store.receive({ source: "lyrics", matches: [], confident: false }, 6500)
    store.receive({ source: "lyrics", matches: [], confident: false }, 10000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]).toMatchObject({ songId: "old", confident: true })
  })

  it("waits for both the minimum hold and sustained unsupported results", () => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "lyrics", matches: [item("old", .9)], confident: true }, 1000)
    store.receive({ source: "lyrics", matches: [], confident: false }, 1100)
    store.receive({ source: "lyrics", matches: [], confident: false }, 6000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]?.songId).toBe("old")
    store.receive({ source: "lyrics", matches: [], confident: false }, 7000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })

  it("does not treat weak lyric results as evidence against a sound confirmation", () => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "sound", matches: [item("old", .9)], confident: true }, 1000)
    store.receive({ source: "lyrics", matches: [], confident: false }, 1100)
    store.receive({ source: "lyrics", matches: [item("other", .25)], confident: false }, 8000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]).toMatchObject({ songId: "old", confident: true })
  })

  it("does not retire a song early just because no lyric events arrive", () => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "lyrics", matches: [item("old", .9)], confident: true }, 1000)
    store.receive({ source: "lyrics", matches: [], confident: false }, 2000)
    store.expire(8500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]?.songId).toBe("old")
  })
})

describe("useful candidates through incomplete lyrics", () => {
  beforeEach(() => useSongMatchStore.getState().clear())

  it("keeps a useful suggestion when new incomplete words still support it", () => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "lyrics", matches: [item("a", .7)], confident: false, evidence: "first clear phrase" }, 1000)
    store.receive({ source: "lyrics", matches: [item("a", .25)], confident: false, evidence: "new fragment" }, 5500)
    store.expire(6500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]).toMatchObject({ songId: "a", confident: false })
  })

  it("does not extend a suggestion from duplicate fragments or noise", () => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "lyrics", matches: [item("a", .7)], confident: false, evidence: "first phrase" }, 1000)
    store.receive({ source: "lyrics", matches: [item("a", .25)], confident: false, evidence: "new fragment" }, 4000)
    store.receive({ source: "lyrics", matches: [item("a", .25)], confident: false, evidence: "new fragment" }, 8000)
    store.expire(9500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })

  it("does not start or revive a suggestion from a weak fragment alone", () => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "lyrics", matches: [item("a", .25)], confident: false, evidence: "short words" }, 1000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
    store.receive({ source: "lyrics", matches: [item("a", .7)], confident: false, evidence: "clear words" }, 2000)
    store.expire(8000)
    store.receive({ source: "lyrics", matches: [item("a", .25)], confident: false, evidence: "different fragment" }, 9000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })

  it("does not revive a retired previous song from a later weak fragment", () => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "lyrics", matches: [item("old", .9)], confident: true, evidence: "clear phrase" }, 1000)
    store.receive({ source: "lyrics", matches: [], confident: false }, 2000)
    store.receive({ source: "lyrics", matches: [], confident: false }, 7500)
    store.receive({ source: "lyrics", matches: [item("old", .25)], confident: false, evidence: "later weak fragment" }, 7600)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })

  it.each([
    { score: .2, evidence: "different noise" },
    { score: .25, evidence: undefined },
    { score: .25, evidence: " " },
    { score: .25, evidence: "clear phrase" },
  ])("does not extend a candidate without new adequate evidence: $score/$evidence", ({ score, evidence }) => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "lyrics", matches: [item("a", .7)], confident: false, evidence: "clear phrase" }, 1000)
    store.receive({ source: "lyrics", matches: [item("a", score)], confident: false, evidence }, 5500)
    store.expire(6500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })

  it("can keep a freshly supported candidate without keeping its confirmation", () => {
    const store = useSongMatchStore.getState()
    store.receive({ source: "lyrics", matches: [item("a", .9)], confident: true, evidence: "clear phrase" }, 1000)
    store.receive({ source: "lyrics", matches: [], confident: false, evidence: "unclear words" }, 2000)
    store.receive({ source: "lyrics", matches: [item("a", .25)], confident: false, evidence: "fresh fragment" }, 5500)
    store.receive({ source: "lyrics", matches: [], confident: false, evidence: "more unclear words" }, 7500)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]).toMatchObject({ songId: "a", confident: false })
  })
})

describe("recognition turn evidence", () => {
  beforeEach(() => useSongMatchStore.getState().clear())
  it("does not keep confirmation alive by alternating old interim revisions", () => {
    const s = useSongMatchStore.getState()
    s.receive({ source: "lyrics", matches: [item("a", .9)], confident: true, evidence: "all i need is you" }, 1000)
    for (const at of [7000, 13000, 19000, 25000, 31000]) s.receive({ source: "lyrics", matches: [item("a", .6)], confident: false, evidence: at % 12000 === 7000 ? "all i need" : "all i need is you" }, at)
    s.expire(38000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })
  it("does not restart an expired candidate from a duplicate strong interim", () => {
    const s = useSongMatchStore.getState()
    for (const at of [1000, 5000, 9000, 13000, 17000]) s.receive({ source: "lyrics", matches: [item("a", .6)], confident: false, evidence: "same partial phrase" }, at)
    s.expire(21000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)).toEqual([])
  })
  it("allows repeated sung words in a new finalized recognition turn", () => {
    const s = useSongMatchStore.getState()
    const p = { source: "lyrics" as const, matches: [item("a", .6)], confident: false, evidence: "same sung words" }
    s.receive(p, 1000)
    s.receive({ ...p, finalized: true }, 2000)
    s.receive(p, 6500)
    s.expire(8000)
    expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]?.songId).toBe("a")
  })
})

it("accepts the same initial words after a new recording or recognition turn", () => {
  const s = useSongMatchStore.getState()
  s.clear()
  const p = { source: "lyrics" as const, matches: [item("a", .7)], confident: false, evidence: "same opening words", turnId: 1 }
  s.receive(p, 1000)
  s.expire(7000)
  s.receive({ ...p, turnId: 2 }, 8000)
  expect(mergeSongMatches(useSongMatchStore.getState().bySource)[0]?.songId).toBe("a")
})
