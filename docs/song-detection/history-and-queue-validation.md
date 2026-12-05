# Song history and detected-line queue reveal

Validated 2026-12-05 in the PR4 preview; no commits or merges.

- History stores one strongest snapshot per visible song detection, with observed sources. Current matching only reads bySource; history cannot renew confirmation, candidate timers or automatic following.
- History remains after expiry and idle, with no three-song cap. Clear or a change of active service clears it. History is in memory, not persisted across app restarts.
- Historical Go Live does not label the next ten seconds of audio as that old song.
- Go Live requests reveal of the selected queue item. Tests cover late detected lines, repeated songs in collapsed groups, one-slide songs, plain enqueue, and no scroll takeover during automatic advancement.

## Validation

581 frontend tests passed; TypeScript/Vite build and targeted ESLint passed. Existing bundle-size advisory remains.

Both 100 ms evidence replays are unchanged from before history:

| Recording | Correct | Wrong | Empty | Total |
|---|---:|---:|---:|---:|
| Main | 1463 | 0 | 592 | 2055 |
| Separate | 536 | 0 | 137 | 673 |

These are labelled replay samples, not a general accuracy claim. Physical display scrolling has not been measured; component tests verify the DOM element selected for scrolling and the corresponding live slide.

## Online lookup investigation

Current onlineSearch queries Genius and LRCLIB concurrently, deduplicates title/artist hits and prefers LRCLIB duplicates. LRCLIB import retrieves lyrics by record ID. Genius import fetches lyrics from its webpage rather than a lyric payload in the search response.

LRCLIB official documentation: https://lrclib.net/docs.md
Its v1 q searches title, artist or album fields; it is not a lyric-text search. v1 returns up to 20 results without pagination. Title/artist query Above All Michael W Smith returned HTTP 200 and 20 records. A non-title lyric phrase from that song returned HTTP 200 and zero records.

The preview settings contain no Genius token. The configured Genius search endpoint and import code were inspected, but authenticated Genius capability was not tested; its documentation could not be fetched successfully.

Recommendation for a separate change: reviewed online title/artist lookup and import, then local detection. Reliable arbitrary-lyric discovery needs a verified lyric-search provider or a larger licensed/local lyric index. Neither existing integration accepts microphone audio as a song-identification query.
