# Continuous resampling and startup audio

## Confirmed causes

The capture callback used a fresh interpolation position and rounded the output
length up on every call. A regression test with 512-sample callbacks at 44.1 kHz
produced 160,207 samples from ten seconds of input, instead of 160,000. This made
the recognition audio clock run ahead of real time and could grow the paced queue.

Capture also filled the recognition queue while the provider opened its connection.
The earlier live run dropped 21 frames during startup. Those live results came from
the preceding pacing change, not this change.

## Changes

- Each capture stream owns a continuous linear resampler. Integer phase and the
  previous input sample survive callback boundaries. It waits for the next sample
  when interpolation crosses a boundary. There is no per-callback rounded tail.
- Capture starts first to confirm that the microphone works. Meter updates and
  local recording continue while the recognition provider starts.
- A per-run atomic flag keeps startup audio out of the recognition queue. Cloud
  providers open it before reporting Connected; AssemblyAI waits for Begin.
  Whisper opens it on Connected. Deepgram REST fallback opens it when its client
  is ready to consume audio, so fallback cannot wait forever for gated input.
- Startup audio is kept in the local recording when recording is enabled. It is
  intentionally absent from live recognition. Speak after the connection is ready.
  Once opened, the flag stays open across reconnects; this is a startup change.
- `[AUDIO-STARTUP] withheld_before_ready_ms=...` reports startup audio separately
  from queue drops. `[AUDIO] Resolved input` reports the actual device and rates.

## Verification

The new regression tests failed before the fixes and passed afterward. Ten simulated
minutes at both 44.1 and 48 kHz now produce exactly 9,600,000 samples at 16 kHz.
Split and variable callbacks match a single buffer, including upsampling and empty
callbacks. Equal-rate input passes through unchanged.

A local WebSocket test holds back AssemblyAI Begin. The startup flag stays closed
through the HTTP upgrade, opens before Connected, and preserves the first live
packet. A rejected session leaves it closed. A capture test withholds 1,000 startup
frames without filling the queue, then forwards the first ready frame.

The app was not restarted. A live microphone comparison is still required before
claiming a measured latency reduction. The interpolation method remains linear;
this does not add a new audio filter or compensate for device clock inaccuracies.
