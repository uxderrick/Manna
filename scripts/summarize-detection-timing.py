#!/usr/bin/env python3
"""Read Manna timing logs without changing the app. Times are milliseconds."""
import argparse
import csv
import json
import sys
from pathlib import Path


def summarize(lines, output="main"):
    traces = {}
    marker = "[DETECTION-TIMING] "
    for line in lines:
        if marker not in line:
            continue
        try:
            event = json.loads(line.split(marker, 1)[1])
        except (ValueError, IndexError):
            continue  # Periodic capture summaries are not per-transcript JSON.
        key, stage = event.get("trace_id"), event.get("stage")
        if not key or not stage or event.get("output", output) != output:
            continue
        trace = traces.setdefault(key, {})
        trace[stage] = event
    for key, events in traces.items():
        if "detection_received" not in events:
            continue
        received = events["transcript_received"] if "transcript_received" in events else {}
        detection = events.get("detection_emitted", {})
        paint = events.get("paint_opportunity", {})
        yield {
            "trace_id": key,
            "reference": events["detection_received"].get("reference", ""),
            "capture_to_send_ms": received.get("capture_to_send_ms"),
            "send_to_transcript_ms": received.get("send_to_transcript_ms"),
            "detection_ms": detection.get("detection_ms"),
            "approx_native_to_ui_ms": events.get("frontend_received", {}).get("approximate_native_to_frontend_ms"),
            "translation_lookup_ms": events.get("translation_lookup", {}).get("elapsed_ms"),
            "ui_to_go_live_request_ms": events.get("go_live_requested", {}).get("since_frontend_received_ms"),
            "ready_wait_ms": events.get("go_live_committed", {}).get("since_request_ms"),
            "commit_to_paint_ms": paint.get("since_go_live_committed_ms"),
            "output_preparation_ms": events.get("output_draw", {}).get("preparation_ms"),
            "output_draw_ms": events.get("output_draw", {}).get("draw_ms"),
            "state": "paint_opportunity" if paint else "auto_suppressed" if "auto_suppressed" in events else "not_projected",
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", nargs="?", type=Path, default=Path.home() / "Library/Logs/com.manna.app/Manna.log")
    parser.add_argument("--output", choices=["main", "alt"], default="main")
    args = parser.parse_args()
    with args.log.open(encoding="utf-8", errors="replace") as log:
        rows = list(summarize(log, args.output))
    if not rows:
        print("No traced detections yet. Run the instrumented app and detect a scripture first.", file=sys.stderr)
        return
    writer = csv.DictWriter(sys.stdout, fieldnames=list(rows[0]))
    writer.writeheader()
    writer.writerows(rows)


if __name__ == "__main__":
    main()
