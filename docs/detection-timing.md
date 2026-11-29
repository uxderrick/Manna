# Detection-to-projection timing

These diagnostics record where Manna spends time without changing speech providers, detection thresholds, cooldowns, audio batches, or projection behavior. They become active after starting the instrumented build.

## Read a report

On macOS:

```sh
python3 scripts/summarize-detection-timing.py
```

Pass a log path on other systems, or use `--output alt` for the alternate output. The script reads the existing log and prints CSV. Blank cells mean unavailable, never zero. It does not start the app or send audio anywhere.

Each transcript has a trace ID containing a run ID, socket generation, and sequence. Reconnects restart provider word offsets, so their audio-to-send mappings are separate. Direct, quotation, reading-mode, and semantic results carry the originating trace to Preview, Go Live, and output. Sentence buffering uses the first contributing transcript as its origin. The report summarizes the latest stages per trace; use one take per detected reference when comparing clips. Multiple references from one transcript share its trace.

## Interpret the columns

| Column | Meaning |
| --- | --- |
| `capture_to_send_ms` | Estimated time from the final word's audio reaching the capture callback to completion of its WebSocket send. Includes local audio queues, batching, and pacing. |
| `send_to_transcript_ms` | Time from sending that word's audio to receipt of its transcript. Combines network and provider processing; it cannot separate the two. |
| `detection_ms` | Native time from that transcript's receipt to a detection result. Includes native event queue, detection, and relevant worker/buffer waits. |
| `approx_native_to_ui_ms` | Approximate native-to-frontend delivery time, using host epoch clocks. Clock inconsistencies are shown as unavailable. |
| `translation_lookup_ms` | Frontend verse/translation lookup, when required. Overlaps frontend wait; do not add it again. |
| `ui_to_go_live_request_ms` | Time in the frontend before Go Live is requested. Includes operator reaction and Preview selection in manual mode. |
| `ready_wait_ms` | Time from Go Live request to committing a prepared slide. Includes output checks and any remaining preparation. |
| `commit_to_paint_ms` | Time from commit to a browser paint opportunity on the selected output. Includes transport, preparation if cold, and drawing. |
| `output_preparation_ms`, `output_draw_ms` | Breakdown inside output rendering. These overlap `commit_to_paint_ms`; do not add them again. |

All durations are milliseconds. Native durations use a monotonic clock. Native/frontend transport and cross-window spans use host epoch anchors and are estimates. Capture time is inferred from the existing audio-frame callback timestamp, not a microphone hardware timestamp. Unsupported offsets, missing words, evicted history, and local/REST recognition have unknown capture-to-transcript values. Local/REST still receive trace IDs for detection-to-output analysis.

The audio anchor is the **last word in the transcript**, which may follow or precede the scripture reference. It is not automatically the precise spoken scripture boundary. For speech-to-reference benchmarking, use isolated reference clips or manually annotate the relevant word. A few milliseconds of frame timestamp/rounding uncertainty are expected.

## Extra diagnostic events

Search the log for `[DETECTION-TIMING]`. Periodic `audio_capture` summaries show capture-to-fanout age, native STT queue depth, and cumulative fanout drops. They are emitted at most once every five seconds, rather than per audio frame. Upstream driver/CPAL drops are not counted by that counter. Bounded sample and send histories retain at most 4096 entries each.

Per-trace events show direct-pattern/merge completion, semantic enqueue/worker/lock/search stages, queue-full skips, semantic cooldown, frontend receipt, manual wait, auto cooldown suppression, preparation state, request, commit, output receipt, draw, and paint opportunity. Existing Go Live timing logs remain available. No credentials, PCM audio, or transcript text are added to these diagnostics; reference labels appear in frontend detection records.

Timing metadata does not affect prepared-frame cache keys. It stays out of queue items and session transcript/detection database writes. Live monitor/history state may hold it in memory.

## First measurement session

1. After a restart is allowed, select a known input device and start listening.
2. Say an isolated reference, then select it and click Go Live. Repeat with a reference spoken inside a longer sentence.
3. Repeat with the church audio connection, using the same phrases and provider.
4. Run the report and compare the stages. Keep manual-mode reaction time separate from system time.
5. For physical display latency, record the source audio and screen together. Browser paint opportunities do not measure HDMI, LED processors, projector latency, or wireless/mixer delay before the computer receives audio.
