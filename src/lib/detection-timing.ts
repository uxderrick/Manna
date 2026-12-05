import { info } from "@tauri-apps/plugin-log"

/** Diagnostic metadata only. Never part of a slide's visual/cache identity. */
export interface DetectionTiming {
  trace_id: string
  stream_id: number
  received_unix_ms: number
  detection_ms?: number | null
  capture_to_send_ms?: number | null
  send_to_transcript_ms?: number | null
  capture_to_transcript_ms?: number | null
  frontend_received?: number
  preview_selected?: number
  go_live_requested?: number
  go_live_committed?: number
  output_received?: number
}
type Stage =
  | "frontend_received"
  | "preview_selected"
  | "go_live_requested"
  | "go_live_committed"
  | "output_received"
const now = () => performance.timeOrigin + performance.now()
export function timingElapsed(
  start: number | undefined,
  at = now()
): number | null {
  return start === undefined ||
    !Number.isFinite(start) ||
    !Number.isFinite(at) ||
    at < start
    ? null
    : Math.round((at - start) * 100) / 100
}
export function logDetectionTiming(
  timing: DetectionTiming | undefined,
  stage: string,
  measurements: Record<string, unknown> = {}
) {
  if (!timing) return
  void info(
    `[DETECTION-TIMING] ${JSON.stringify({ trace_id: timing.trace_id, stage, ...measurements })}`
  ).catch(() => {})
}
export function markDetectionTiming(
  timing: DetectionTiming | undefined,
  stage: Stage
): DetectionTiming | undefined {
  if (!timing) return undefined
  const time = now()
  const updated = { ...timing, [stage]: time }
  const elapsed = (start?: number) => timingElapsed(start, time)
  logDetectionTiming(updated, stage, {
    approximate_native_to_frontend_ms:
      stage === "frontend_received"
        ? elapsed(timing.received_unix_ms + (timing.detection_ms ?? 0))
        : undefined,
    since_frontend_received_ms: elapsed(timing.frontend_received),
    since_preview_ms: elapsed(timing.preview_selected),
    since_request_ms: elapsed(timing.go_live_requested),
    since_commit_ms: elapsed(timing.go_live_committed),
  })
  return updated
}
