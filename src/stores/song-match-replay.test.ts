import { expect, it } from "vitest"
import trace from "./__fixtures__/song-match-replay.json"
import {
  mergeSongMatches,
  useSongMatchStore,
  type SongMatchSource,
} from "./song-match-store"

/** Anonymized event trace: real store, controlled time, no microphone or cloud API. */
it("replays song changes, interim support, duplicate evidence and silence", () => {
  const store = useSongMatchStore.getState()
  store.clear()
  for (const event of trace) {
    if (event.expire) store.expire(event.at)
    else
      store.receive(
        {
          source: event.source as SongMatchSource,
          matches: [
            {
              songId: event.song!,
              score: event.score!,
              stanza: 0,
              line: event.evidence ?? null,
            },
          ],
          confident: event.confident!,
          evidence: event.evidence,
        },
        event.at
      )
    const top = mergeSongMatches(useSongMatchStore.getState().bySource)[0]
    expect(top?.songId ?? null, `top at ${event.at} ms`).toBe(event.top)
    expect(top?.confident ?? false, `confidence at ${event.at} ms`).toBe(
      event.sure
    )
  }
  store.clear()
})
