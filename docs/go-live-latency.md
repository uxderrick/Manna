# Go Live preparation latency

## Evidence

Run `1795961178126-0`, trace `:1:27` (John 3:3) showed:

- Preview selection to Go Live request: 1 ms.
- Go Live request to commit: 326 ms. Preparation was still pending.
- Commit to output paint opportunity: 4 ms, using the prepared frame cache.

This was a preparation wait rather than a slow draw. The old logs do not separate
native window discovery, renderer startup, font/image/video loading, and rendering,
so they cannot attribute all 326 ms to any one of those steps.

The code had two avoidable cold paths. With no Preview, the preparation bridge did
not ensure a hidden output existed. Detection cards started preparing their verse
only on selection; clicking Go Live selects and takes in the same action.

## Change

The operator bridge now ensures the hidden main renderer exists at startup, without
showing it. The newest detection with usable text and a known translation is sent
to each open output for speculative preparation. Theme/background/text changes
produce a new frame identity; repeated transcript metadata does not.

A selected Preview has priority in the existing two-frame cache. Speculative work
can replace an older candidate but cannot evict that Preview. Selecting the same
frame shares any pending preparation or reuses the completed frame. Reloaded
outputs receive the current candidate again. Failures in speculative work do not
change Preview, live content, or the operator's readiness indicator.

The exact selected frame still needs confirmation from all required outputs. A
click before preparation finishes still waits. Split verses, queue highlights,
and retained translations can differ from the speculative unsplit detection;
these correctly fall back to ordinary preparation. No stale or mismatched image
is shown to hide latency.

## Diagnostics and verification

New per-trace stages separate `preparation_discovery`, `take_window_checks`,
`frame_preparation` (fonts, image, video, render, total), `detection_prepared`,
and `preparation_ack`. Existing request, commit, and paint stages remain.

Regression tests failed before implementation for missing early detection work,
preview eviction by speculation, missing reload replay, and lazy renderer startup.
A deterministic integration test makes the cold builder take 326 ms, finishes that
work before the operator click, and verifies the take reuses it without advancing
the simulated clock. This is not a live latency measurement.

The running application and its checkout were left untouched. Live validation
requires a later authorized restart. Compare the new stages for the same trace;
physical HDMI latency is outside these measurements.
