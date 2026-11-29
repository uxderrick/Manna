import importlib.util
import json
from pathlib import Path
import unittest
spec = importlib.util.spec_from_file_location("report", Path(__file__).with_name("summarize-detection-timing.py"))
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)

class TimingReportTest(unittest.TestCase):
    def test_separates_stages_and_outputs_with_missing_values(self):
        def event(stage, **values):
            return '[native prefix] [DETECTION-TIMING] ' + json.dumps(dict(trace_id="a", stage=stage, **values))
        lines = [
            event("transcript_received", capture_to_send_ms=100, send_to_transcript_ms=500),
            event("detection_emitted", detection_ms=2),
            event("detection_received", reference="John 1:1"),
            event("go_live_requested", since_frontend_received_ms=900),
            event("go_live_committed", since_request_ms=30),
            event("paint_opportunity", output="main", since_go_live_committed_ms=4),
            event("paint_opportunity", output="alt", since_go_live_committed_ms=40),
            '[DETECTION-TIMING] stage=audio_capture queue_frames=0',
        ]
        row = list(report.summarize(lines))[0]
        self.assertEqual(row["commit_to_paint_ms"], 4)
        self.assertEqual(row["ready_wait_ms"], 30)
        self.assertEqual(row["ui_to_go_live_request_ms"], 900)
        self.assertIsNone(row["output_draw_ms"])
        self.assertEqual(list(report.summarize(lines, "alt"))[0]["commit_to_paint_ms"], 40)

    def test_reports_suppression_without_inventing_a_projection(self):
        lines = ['[DETECTION-TIMING] ' + json.dumps(dict(trace_id="b", stage=stage)) for stage in ["detection_received", "auto_suppressed"]]
        row = list(report.summarize(lines))[0]
        self.assertEqual(row["state"], "auto_suppressed")
        self.assertIsNone(row["commit_to_paint_ms"])
        self.assertEqual(list(report.summarize(['old unrelated log'])), [])

if __name__ == "__main__":
    unittest.main()
