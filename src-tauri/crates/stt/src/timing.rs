//! Bounded diagnostic timelines. No audio, credentials, or transcript text is logged.
use serde::Serialize;
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub fn unix_ms() -> u64 {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
    )
    .unwrap_or(u64::MAX)
}
fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}
static RUN: AtomicU64 = AtomicU64::new(0);

/// Portable trace fields; Instant is retained only inside the native process.
#[derive(Clone, Debug, Serialize)]
pub struct TranscriptTiming {
    pub trace_id: String,
    pub stream_id: u64,
    pub received_unix_ms: u64,
    pub capture_to_send_ms: Option<f64>,
    pub send_to_transcript_ms: Option<f64>,
    pub capture_to_transcript_ms: Option<f64>,
    pub detection_ms: Option<f64>,
    #[serde(skip)]
    pub received_at: Instant,
}
impl TranscriptTiming {
    #[must_use]
    pub fn detected(&self) -> Self {
        let mut trace = self.clone();
        trace.detection_ms = Some(ms(self.received_at.elapsed()));
        trace
    }
    pub fn log(&self, stage: &str) {
        if let Ok(mut json) = serde_json::to_value(self) {
            json["stage"] = stage.into();
            json["native_elapsed_ms"] = ms(self.received_at.elapsed()).into();
            log::info!("[DETECTION-TIMING] {json}");
        }
    }
}
#[derive(Debug)]
struct CaptureSpan {
    end: u64,
    samples: u64,
    at: Option<Instant>,
}
#[derive(Debug)]
struct SentSpan {
    stream: u64,
    end: u64,
    at: Instant,
}
#[derive(Debug, Default)]
struct AudioTimeline {
    accepted: u64,
    captures: VecDeque<CaptureSpan>,
    sent: VecDeque<SentSpan>,
    dropped: u64,
    last_summary: Option<Instant>,
}

/// Shared by capture and one provider run. Each reconnect creates a new stream timeline.
#[derive(Debug)]
pub struct TimingSession {
    id: String,
    timeline: Mutex<AudioTimeline>,
    consumed: AtomicU64,
    streams: AtomicU64,
    transcripts: AtomicU64,
}
impl TimingSession {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            id: format!("{}-{}", unix_ms(), RUN.fetch_add(1, Ordering::Relaxed)),
            timeline: Mutex::new(AudioTimeline::default()),
            consumed: AtomicU64::new(0),
            streams: AtomicU64::new(0),
            transcripts: AtomicU64::new(0),
        })
    }
    /// Record the result of `try_send`. Callback wall time estimates the capture instant.
    pub fn captured(
        &self,
        samples: usize,
        callback_unix_ms: u64,
        accepted: bool,
        queue_frames: usize,
    ) {
        let now = Instant::now();
        let age = unix_ms()
            .checked_sub(callback_unix_ms)
            .filter(|age| *age < 120_000);
        if let Ok(mut timeline) = self.timeline.lock() {
            if accepted {
                timeline.accepted += samples as u64;
                let end = timeline.accepted;
                timeline.captures.push_back(CaptureSpan {
                    end,
                    samples: samples as u64,
                    at: age.and_then(|age| now.checked_sub(Duration::from_millis(age))),
                });
                while timeline.captures.len() > 4096 {
                    timeline.captures.pop_front();
                }
            } else {
                timeline.dropped += 1;
            }
            if timeline
                .last_summary
                .is_none_or(|last| now.duration_since(last) >= Duration::from_secs(5))
            {
                log::info!("[DETECTION-TIMING] stage=audio_capture run={} callback_to_fanout_ms={age:?} queue_frames={queue_frames} dropped_frames={}", self.id, timeline.dropped);
                timeline.last_summary = Some(now);
            }
        }
    }
    pub fn stream(self: &Arc<Self>, rate: u32) -> Arc<StreamTiming> {
        Arc::new(StreamTiming {
            session: self.clone(),
            id: self.streams.fetch_add(1, Ordering::Relaxed),
            rate,
            base: Mutex::new(None),
            sent_samples: AtomicU64::new(0),
        })
    }
}
#[derive(Debug)]
pub struct StreamTiming {
    session: Arc<TimingSession>,
    id: u64,
    rate: u32,
    base: Mutex<Option<u64>>,
    sent_samples: AtomicU64,
}
impl StreamTiming {
    pub fn consumed(&self, samples: usize) {
        let offset = self
            .session
            .consumed
            .fetch_add(samples as u64, Ordering::Relaxed);
        if let Ok(mut base) = self.base.lock() {
            if base.is_none() {
                *base = Some(offset);
            }
        }
    }
    pub fn sent(&self, samples: usize) {
        let end = self
            .sent_samples
            .fetch_add(samples as u64, Ordering::Relaxed)
            + samples as u64;
        if let Ok(mut timeline) = self.session.timeline.lock() {
            timeline.sent.push_back(SentSpan {
                stream: self.id,
                end,
                at: Instant::now(),
            });
            while timeline.sent.len() > 4096 {
                timeline.sent.pop_front();
            }
        }
    }
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "validated positive finite seconds are rounded up to a bounded audio sample index"
    )]
    pub fn transcript(&self, last_word_seconds: Option<f64>) -> TranscriptTiming {
        let received_at = Instant::now();
        let word_sample = last_word_seconds
            .filter(|end| self.rate > 0 && end.is_finite() && *end > 0.0 && *end < 86_400.0)
            .map(|end| (end * f64::from(self.rate)).ceil() as u64);
        let base = self.base.lock().ok().and_then(|base| *base);
        let (mut capture, mut sent) = (None, None);
        if let (Some(sample), Some(base), Ok(timeline)) =
            (word_sample, base, self.session.timeline.lock())
        {
            if let Some(span) = timeline
                .captures
                .iter()
                .find(|span| span.end >= base + sample && span.end - span.samples < base + sample)
            {
                capture = span.at.and_then(|at| {
                    let remainder = u32::try_from(span.end - base - sample).ok()?;
                    at.checked_sub(Duration::from_secs_f64(
                        f64::from(remainder) / f64::from(self.rate),
                    ))
                });
            }
            // Send offsets restart for each socket; sent records are scoped below by stream.
            sent = timeline
                .sent
                .iter()
                .find(|span| span.stream == self.id && span.end >= sample)
                .map(|span| span.at);
        }
        if sent.is_none() {
            capture = None;
        }
        let trace = TranscriptTiming {
            trace_id: format!(
                "{}:{}:{}",
                self.session.id,
                self.id,
                self.session.transcripts.fetch_add(1, Ordering::Relaxed)
            ),
            stream_id: self.id,
            received_unix_ms: unix_ms(),
            capture_to_send_ms: capture
                .zip(sent)
                .and_then(|(a, b)| b.checked_duration_since(a))
                .map(ms),
            send_to_transcript_ms: sent
                .and_then(|at| received_at.checked_duration_since(at))
                .map(ms),
            capture_to_transcript_ms: capture
                .and_then(|at| received_at.checked_duration_since(at))
                .map(ms),
            detection_ms: None,
            received_at,
        };
        trace.log("transcript_received");
        trace
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reconnect_uses_new_socket_offsets_and_send_records() {
        let session = TimingSession::new();
        let now = Instant::now();
        {
            let mut timeline = session.timeline.lock().unwrap();
            timeline.captures.push_back(CaptureSpan {
                end: 1600,
                samples: 1600,
                at: Some(now - Duration::from_millis(100)),
            });
            timeline.captures.push_back(CaptureSpan {
                end: 3200,
                samples: 1600,
                at: Some(now - Duration::from_millis(50)),
            });
        }
        let first = session.stream(16_000);
        first.consumed(1600);
        first.sent(1600);
        session.timeline.lock().unwrap().sent[0].at = now - Duration::from_millis(200);
        let second = session.stream(16_000);
        second.consumed(1600);
        second.sent(1600);
        let trace = second.transcript(Some(0.1));
        assert_eq!(trace.stream_id, 1);
        assert!(trace.capture_to_transcript_ms.unwrap() >= 50.0);
        assert_eq!(*second.base.lock().unwrap(), Some(1600));
        assert!(trace.capture_to_send_ms.is_some());
        assert_ne!(first.transcript(Some(0.1)).trace_id, trace.trace_id);
    }
    #[test]
    fn missing_invalid_unsent_and_evicted_offsets_are_unknown() {
        let session = TimingSession::new();
        let stream = session.stream(16_000);
        stream.consumed(1600);
        for end in [None, Some(f64::NAN), Some(-1.0), Some(10.0)] {
            let trace = stream.transcript(end);
            assert!(trace.capture_to_transcript_ms.is_none());
            assert!(trace.send_to_transcript_ms.is_none());
        }
    }
    #[test]
    fn capture_history_is_bounded_and_drops_do_not_advance_audio_offsets() {
        let session = TimingSession::new();
        session.captured(160, unix_ms(), false, 64);
        for _ in 0..4100 {
            session.captured(160, unix_ms(), true, 0);
        }
        let timeline = session.timeline.lock().unwrap();
        assert_eq!(timeline.captures.len(), 4096);
        assert_eq!(timeline.accepted, 4100 * 160);
        assert_eq!(timeline.dropped, 1);
    }
    #[test]
    fn serialization_never_contains_monotonic_clock_or_audio() {
        let trace = TimingSession::new()
            .stream(16_000)
            .transcript(None)
            .detected();
        let value = serde_json::to_value(trace).unwrap();
        assert!(value.get("received_at").is_none());
        assert!(value["capture_to_transcript_ms"].is_null());
        assert!(value["detection_ms"].is_number());
    }
}
