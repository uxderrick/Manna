# Audio-send pacing

This fix builds on detection timing. The previous schedule waited one full audio-chunk duration after each WebSocket write completed. Write time and timer overhead therefore accumulated over the session, making the sender fall behind live capture and eventually filling its queues.

The new schedule advances by the amount of audio sent, using a monotonic clock. Ordinary write and timer overhead fits inside the existing audio period. Up to 20 ms of timing slip can be recovered; a larger scheduling gap resets the schedule. A long socket write restarts pacing with a full chunk interval, so it does not earn a burst of catch-up sends. An idle source also restarts the schedule.

AssemblyAI audio chunks remain 50–1000 ms, with the existing 100 ms target and final-tail padding. Deepgram's unpaced transport is unchanged. Audio is not discarded or reordered by this fix. Existing bounded channels and fanout drop counters remain in place. A genuinely slow or blocked connection can still fill those channels; this change removes avoidable steady-state pacing drift, not the physical network limit.

This follows AssemblyAI's guidance to schedule against elapsed audio time instead of sleeping for a fixed interval after sending:
https://www.assemblyai.com/docs/streaming/guides/stream_prerecorded_file_realtime

## Verification

- A deterministic ten-minute simulation adds 8 ms of write work and 1–4 ms of timer jitter per 100 ms packet. The previous behavior accumulated 62.992 seconds of lag. The corrected schedule stays within the test's 20 ms bound.
- A separate simulation supplies 10 ms microphone callbacks and checks that ordinary write overhead does not fill the capture queue.
- Tests cover long writes, idle/resume, and a 50 ms final packet.
- Existing local WebSocket tests cover startup, valid chunk lengths, preservation of all samples, buffered pacing, reconnect pacing, and final tails. No real cloud audio upload is required.

After a restart is allowed, compare the timing logs for the same input/provider over several minutes. Watch `capture_to_send_ms`, `queue_frames`, and `dropped_frames`. Confirm that the audio queue no longer grows simply with session duration. Provider recognition time and physical microphone/display delay remain separate measurements.

## Workspace boundary

The running `detection-timing` checkout was left unchanged. Its uncommitted timing instrumentation was copied into the `audio-send-pacing` checkout so the eventual test build includes both. The pacing-only patch is saved in the ignored `artifacts/audio-pacing-only.patch` file for focused review; it changes the pacing helper, its registration, and the WebSocket writer. No commit, push, or app restart is part of this task.
