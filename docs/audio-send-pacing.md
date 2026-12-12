# Audio-send pacing

Manna schedules AssemblyAI writes against elapsed audio time. Resetting the schedule after every delay above 20 ms caused repeated short stalls to accumulate. In a ten-minute simulation with a 155 ms write every second, the old sender fell 93 seconds behind.

The sender normally writes 100 ms of audio at a time. If a write or timer runs late, the next write can include up to four more queued packets whose deadlines have passed. This keeps the existing queue capacity and preserves sample order. Writes start at least 50 ms apart. A stall longer than 500 ms or a long idle gap resets the schedule so the sender cannot use old time to send a burst.

A sustained network outage can still fill the queues. Deepgram and local Whisper do not use this schedule.

This follows AssemblyAI's guidance to schedule against elapsed audio time instead of sleeping for a fixed interval after sending:
https://www.assemblyai.com/docs/streaming/guides/stream_prerecorded_file_realtime

## Verification

- A deterministic ten-minute simulation adds 8 ms of write work and 1–4 ms of timer jitter per 100 ms packet. The previous behavior accumulated 62.992 seconds of lag. The corrected schedule stays within the test's 20 ms bound.
- A separate simulation supplies 10 ms microphone callbacks and checks that ordinary write overhead does not fill the capture queue.
- The intermittent 155 ms write simulation now keeps the peak scheduling delay below 100 ms.
- With simulated 310 ms writes, at most four 100 ms packets are due at once over ten minutes.
- Tests cover delayed timers, long writes, idle/resume, ordered delivery before close, and a 50 ms final packet.
- Existing local WebSocket tests cover startup, valid chunk lengths, preservation of all samples, buffered pacing, reconnect pacing, and final tails. No real cloud audio upload is required.

After a restart is allowed, compare the timing logs for the same input/provider over several minutes. Watch `capture_to_send_ms`, `queue_frames`, and `dropped_frames`. Confirm that the audio queue no longer grows simply with session duration. Provider recognition time and physical microphone/display delay remain separate measurements.
