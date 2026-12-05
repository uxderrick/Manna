# Room-recording preview validation — 2026-12-01

Scope: local PR #4 preview. No merge or release. Tests use the existing local
microphone recordings; no audio was uploaded or newly requested from the operator.

## Changes

- Deliver intact microphone audio to transcription first, and also to CLEWS.
  YAMNet observes activity for idle handling; it does not zero waveform sections.
- Require cosine similarity of at least 0.5 plus the existing relative lead.
  Require support from a later audio check. Continuation uses cosine 0.45 and
  relative margin 2.0; an early strong check can still allow confirmation at 6 s.
  Reset this evidence on source/library/plan resets. Rechecking unchanged audio
  cannot count as repeat evidence.
- Prefer fresh confirmed lyrics when sound conflicts. Keep confirmations for
  8 s, and useful unconfirmed candidates for 5 s through unclear lines.
  Hide unconfirmed scores below 0.35. A materially stronger or newly confirmed
  candidate can replace the current one; repeated weak alternatives do not
  refresh its lifetime.
- Keep operator-confirmed learning separate from classifier resets, reject
  short/silent recordings, and show save success/failure.

## Method and results

The private replay workspace is `/tmp/manna-song-optimization`.
It contains a read-only database snapshot, labelled time ranges, cached model
outputs, and repeatable native/TypeScript replay runners. These files include
local recording-derived data and are not committed.

Audio checks covered 75 windows, including held-out singing, a song absent from
the reference library, spoken mic checks/scripture, silence, and low room noise.
Continuous checks replayed approximately four minutes through the actual Rust
matcher and the installed CLEWS model. Training references overlapping the test
passage were excluded. A reference from the first Above All take was enabled
only after its recording no longer overlapped the later query window.

The original masked continuous replay produced 3 wrong confident sound updates.
The intact-audio policy with repeat evidence produced 0 wrong confident updates
and 1 correct confident update; most audio-only windows remained unconfirmed.
This is deliberately conservative, not a claim of high audio-only recall.

Interface ranking was sampled every 500 ms using recorded lyric events and the
continuous sound results:

| Trace | Before: correct / wrong / empty samples | After | Top changes before → after |
|---|---|---|---|
| Main recording | 303 / 15 / 97 | 303 / 2 / 110 | 36 → 20 |
| Separate earlier lyrics trace | 94 / 7 / 36 | 100 / 0 / 37 | 19 → 10 |

The earlier trace accepts manually verified versions of To God Be The Glory
stored under three different library IDs. The main trace's two remaining wrong
samples are brief holds of the previous song during a transition. Counts are
local replay observations, not population accuracy estimates. Sound checking
remained roughly 170 ms per inference on this machine; lyric lookup was roughly
9 ms. Neither number measures complete microphone-to-projector latency.

## Limits and review boundaries

These recordings cover this operator and room, with a small and partly noisy
reference library. They do not establish a universal optimum. Existing research
replay data was unavailable locally; the tests requiring it remain ignored.

Review audio routing/learning, matching policy/ranking, and temporary diagnostics
as separate behavior groups. Detailed native timing is now opt-in with `MANNA_SONG_DIAGNOSTICS=1`.
The temporary UI diagnostic bridge and extra WebSocket/capture probes were removed. No recording-derived fixtures or model weights belong
in the source diff.

## Verification

- 539 frontend tests passed; TypeScript and targeted ESLint checks passed.
- 186 native tests passed; 10 tests needing external services, FFmpeg, or
  unavailable research fixtures remained ignored.
- Production frontend and native preview builds passed. Vite reported its
  bundle-size advisory. Clippy correctness/suspicious checks passed, with
  nonfatal style warnings elsewhere in the app.
- Original checkout, live contact data, remote PRs, and releases were unchanged.

## Code-review fixes — 2026-12-02

All eight review findings were addressed in the isolated preview; no commit or
merge was made. Review the existing audio/policy changes and these follow-up
fixes as separate behavior groups. Their combined diff is larger than a small PR;
keep those boundaries when preparing commits or PRs later.

- Hard-limit both lyrics matching and song following to their normalized word
  limits, including a single long final transcript. Current evidence is bounded
  too. A 3,854-song stress run retained 24 words from inputs of 24, 96 and 384
  words, with lookup times of 6.48, 6.05 and 5.95 ms on this machine. The old
  384-word case took about 7,795 ms. These are local observations, not a latency
  guarantee or a microphone-to-projector measurement.
- Follow only the song queue item actually sent live. Logo, image, notes,
  scripture, hidden/stopped output and a queue-only selection block stale
  position events immediately. Internal song/queue IDs identify live output.
- Learn from the next 10 seconds after confirmation, not the previous rolling
  clip. Capture timestamps reject delayed frames recorded before confirmation.
  Recording stop, mode exit, a new request or a live song change cancels learning;
  missing audio times out after 30 seconds. A real CLEWS check with an existing
  recording passed using the new 10-second capture. This check wrote no database.
- Saving a song refreshes the active lyrics index. Equal-length edits also
  invalidate it, even if the previous database stamp would have stayed the same.
- Fresh, sufficiently strong interim words can maintain the same confirmed
  song. Unchanged or weak interim words cannot renew confirmation.
- Keeping a secondary song after idle does not inherit the first song's
  confidence. Confirmation now always belongs to a specific song.
- Check in an anonymized event trace and reusable lyrics replay tool. Private
  recordings, embeddings and model weights remain outside the repository.
- Detailed native timing is off by default. Set `MANNA_SONG_DIAGNOSTICS=1`
  before starting the app to enable it. No UI diagnostic IPC runs per result.

### Repeatable checks

Run from the repository root:

```sh
bun run test:run src/stores/song-match-replay.test.ts src/hooks/use-song-follow.test.ts src/stores/song-match-store.test.ts
cargo run --manifest-path src-tauri/Cargo.toml -p rhema-songmatch --example lyrics_replay -- src-tauri/crates/songmatch/tests/fixtures/lyrics-replay.json
cargo run --manifest-path src-tauri/Cargo.toml -p rhema-songmatch --example lyrics_replay -- src-tauri/crates/songmatch/tests/fixtures/lyrics-replay.json --stress
```

The replay tool also accepts a private local JSON file with the same schema.
The ranking fixture contains made-up song IDs and words, not service data.
To test learning with an installed model and an existing local recording:

```sh
MANNA_TEST_CLEWS=/path/to/clews_int8.onnx MANNA_TEST_PCM_F32=/path/to/20-seconds-mono-16khz.f32 cargo test --manifest-path src-tauri/Cargo.toml --lib recorded_audio_learns_from_the_new_ten_second_capture -- --ignored --nocapture
```

The PCM file contains little-endian float32 samples. The test takes only its
second 10 seconds, runs the actual model and verifies the resulting embedding.
It makes no network requests and saves no fingerprints.

### Current validation

551 frontend tests and 199 native tests passed, plus the explicit recorded-audio
model test (200 native checks in total). Eight tests requiring external services,
FFmpeg or unavailable research fixtures remain unrun; the model check was run
explicitly despite being ignored in the default suite. TypeScript, targeted
ESLint, production frontend build, native preview build and Clippy's correctness
and suspicious checks passed. Clippy still reports existing style warnings;
Vite still reports its bundle-size advisory.

The two private ranking replays remain at 303 correct / 2 previous-song holds /
110 empty samples and 100 correct / 0 wrong / 37 empty samples. They do not prove
perfect detection or universal room accuracy. No new microphone recording was
requested. The original checkout remains clean.

## Follow-up: previous-song transition holds — 2026-12-02

The two remaining wrong samples were previous lyric confirmations still held
7.79 and 7.61 seconds after their last confirmation. New lyric results had
continued arriving without supporting those songs. The ordinary eight-second
expiry alone did not distinguish this from a brief pause.

A lyrics confirmation can now retire after both six seconds since confirmation
and four seconds of continuing unsupported lyric results. A matching result of
at least 0.5 resets the unsupported interval; genuine new supporting words keep
using the existing confidence-renewal rule. Retirement also removes the old
retained candidate, so it cannot reappear as the first unconfirmed suggestion.
No new lyric events means ordinary eight-second expiry still applies. Weak
lyrics do not cancel an independent sound confirmation. This rule changes only
suggestions; it does not change the operator's live slide.

Six new tests cover the two anonymized transition sequences, recovery within an
unclear passage, the minimum hold boundary, no further events, and independent
sound confirmation. All 557 frontend tests passed. TypeScript/production build,
targeted ESLint and diff whitespace checks passed. Native code did not change
in this follow-up; the earlier native checks still apply to that code.

Both private traces were replayed through the changed store:

| Trace | Before correct / wrong / empty | After correct / wrong / empty |
|---|---|---|
| Main recording, 415 samples | 303 / 2 / 110 | 292 / 0 / 123 |
| Separate recording, 137 samples | 100 / 0 / 37 | 100 / 0 / 37 |

These samples are 500 ms apart. Both previous-song holds are gone. The trade-off
in the main trace is 11 previously correct held samples (5.5 seconds) becoming
empty during unclear lyrics, plus the two wrong samples becoming empty. Top
changes increased from 20 to 26. The second trace is unchanged. This is a
conservative stale-result fix, not an improvement in recognizing unclear words.
The cached traces omit transcript evidence used for live interim renewal, so
these are replay observations, not a new claim of live service accuracy.

The running isolated preview receives this frontend-only change without a native
restart. No commit, merge, model, fingerprint or original-checkout change was
made.

## Follow-up: reduce empty time without restoring stale holds — 2026-12-02

A useful lyric candidate was discarded five seconds after its last score of
0.35 or more, even if new incomplete words still supported that same song.
Fresh fragments scoring at least 0.25 can now extend an existing useful
candidate. They cannot start a new candidate, revive an expired or retired
candidate, or renew confirmation. The evidence must be nonempty and different
from the candidate's last evidence. Duplicate fragments and lower scores cannot
extend the candidate. Its ordinary five-second expiry still applies.

When confidence retires, a candidate with newer supporting evidence may remain
as an unconfirmed suggestion. An unsupported candidate from the original
confirmation is removed, as before. The six-second minimum confirmation hold
and four-second unsupported-result rule remain unchanged. This affects the
suggestions panel; it does not alter the operator's live slide.

For a fair before/after comparison, both versions used the same replay input.
The older cached ranking events lacked transcript evidence. Evidence was
reconstructed from the original native lyric log and linked to each UI event by
its event ID. All 129 nonempty main-trace lyric events and all 56 nonempty
validation-trace lyric events were matched. The reconstructed text is the
normalized, bounded heard window; it is not a newly recorded transcript. This
is a closer test of the evidence-dependent rule, but not a perfect reproduction
of every current-segment payload. Keep these results separate from the older
score-only replay tables.

| Trace, sampled every 100 ms | Before correct / wrong / empty | After correct / wrong / empty |
|---|---|---|
| Main recording | 1419 / 0 / 636 | 1463 / 0 / 592 |
| Separate recording | 492 / 0 / 181 | 536 / 0 / 137 |

Across the same evaluated windows, empty time fell from 81.7 to 72.9 seconds:
8.8 seconds less (about 11%). Both traces still have zero wrong top matches.
Top changes fell from 28 to 22 and from 10 to 8. The 500 ms comparison also
improved in both traces with zero wrong results. The original score-only traces
were checked separately: 294 / 0 / 121 and 100 / 0 / 37, respectively. The two
original previous-song transition tests remain green.

Nine new tests cover useful-candidate continuity, duplicate fragments, noise,
missing evidence, expired/retired candidates and confidence retirement. All
566 frontend tests passed. The production frontend build (including TypeScript),
targeted ESLint and diff whitespace checks passed. Native code is unchanged,
so the earlier native/model checks were not repeated. The running preview gets
this frontend-only update without a restart. No commit or merge was made.

## Final review fixes — 2026-12-04

The three review findings were fixed as separate behavior groups. All changes
remain uncommitted in the isolated preview; no merge or history change was made.

1. **Recognition evidence:** track bounded evidence across each recognition
   turn, independently of visible-result expiry. Exact duplicate interims and
   alternating old revisions cannot renew candidates, confirmations or result
   timestamps. Final transcripts end a turn. Native turn IDs also change on
   recording resets and entering songs mode, so a new recording may use the
   same opening words. The history stops accepting interims at 128 distinct
   entries until the next turn; it does not evict old evidence and accidentally
   accept repeated revisions again. Final lines still work at that limit.
   The original two probes now return no matches at 20/37 seconds, instead of
   retaining a stale suggestion/confirmation.
2. **Index refresh:** song saves, deletion refreshes and mode-entry builds run
   on blocking workers. Readers take an immutable shared snapshot under a
   short lock and perform matching after releasing it. A separate build lock
   serializes snapshots and publication, preventing an older build from winning
   a race. Failed refreshes keep the working index and remain dirty for retry.
   Line-mode, auto-chorus and author changes do not rebuild the index. Actual
   lyric, title and source changes do; equal-length lyric edits remain covered.
   The existing rusqlite dependency moved from test-only to production use for
   precise missing-row handling. No new package or version was introduced.
3. **Replay:** expected song labels no longer clear transcript history. Only
   an explicit `reset: true` source boundary clears it. The CLI regression test
   checks retained words across a label change, an explicit reset and an
   unrelated negative passage. The tool reads optional `negative` entries as
   well as the continuous `transcripts` entries.

### Current checks

- 570 frontend tests and 206 native checks passed, including the explicit
  recorded-audio CLEWS test. Eight external-service/data checks remain unrun.
- Frontend production build (including TypeScript), native preview build,
  targeted ESLint, Clippy correctness/suspicious checks and diff whitespace
  checks passed. Existing Clippy style warnings and the Vite chunk-size advisory
  remain; these are not claimed as clean-warning builds.
- Deterministic concurrency tests check old-index availability during a paused
  rebuild, continued use of existing snapshots after replacement, failed-build
  recovery and overlapping refresh order. Real local data with 3,854 songs
  rebuilt in 309 ms while completing 129 concurrent searches; the slowest search
  took 3.87 ms on this run. This is a local observation, not a latency guarantee.
- At 100 ms replay intervals the main trace remains 1463 correct / 0 wrong /
  592 empty; the separate trace remains 536 / 0 / 137. These are exactly the
  previous reduced-empty results: 8.8 seconds less empty time across the same
  evaluated windows, with neither previous-song hold restored. As before,
  transcript evidence for those cached traces was reconstructed from native
  logs; it is not a claim of universal live accuracy.

The native executable was rebuilt. No new microphone recording, contact change,
SMS, commit, push, merge or change to the original checkout was made.
