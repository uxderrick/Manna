# Tested latency changes — 29 November 2026

All four changes were tested together in the development app: timing logs,
audio-send pacing, continuous resampling with startup gating, and early Go Live
preparation. No audio recordings, transcripts, credentials, or runtime logs are
included in these commits.

## Audio

Comparable first-minute medians from runs `1795959899437-0` (pacing only) and
`1795961178126-0` (also resampling/startup fixes):

| Measure | Pacing only | Resampling/startup fixes |
| --- | ---: | ---: |
| Capture to send | 564 ms | 41 ms |
| Capture to transcript | 1,095 ms | 844 ms |
| Queue at about 100 seconds | 11 frames | 1 frame |
| Dropped recognition frames by then | 21 | 0 |

Startup gating kept 1,749 ms of pre-connection audio out of the recognition queue;
local recording continued. The same run later remained at one queued frame and
zero drops after about 29 minutes. Recognition and network delay still vary.

## Go Live

Run `1795961178126-0` had three click-to-commit waits: 326, 19, and 35 ms.
After early renderer startup and detection prewarming, run `1795963037311-0`
had four: 35, 32, 28, and 34 ms. Corresponding click-to-output paint opportunities
were 41, 35, 31, and 38 ms. The previous slowest was 330 ms.

The 326 ms outlier did not recur. Typical click speed stayed similar. New logs
attribute 21–27 ms to window checks and 0–2 ms to selected-frame confirmation.
All four output draws used the prepared frame cache. Different verses were used;
this is a short local comparison, not a controlled performance benchmark.

The unavailable H6 input fell back to the MacBook Pro microphone. Capture timing
estimates use callback timestamps and transcript word offsets. Paint opportunities
do not measure physical HDMI, LED, or projector delay.

## Final verification

- Frontend: 627 tests passed; TypeScript checks passed.
- Native libraries: 176 tests passed; 8 optional tests skipped.
- Timing report: 2 Python tests passed.
- Frontend production build and focused frontend lint checks passed during the
  final Go Live implementation checks. The build retained its bundle-size warning.
