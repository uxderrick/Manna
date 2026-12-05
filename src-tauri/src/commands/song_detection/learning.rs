//! A bounded recording that starts only after the operator confirms a song.
use crossbeam_channel::Sender;
use rhema_songmatch::{listener::Learned, SAMPLE_RATE};
use std::time::{Duration, Instant};

type Reply = Sender<Result<Option<Learned>, String>>;
const SAMPLES: usize = 10 * SAMPLE_RATE;
const TIMEOUT: Duration = Duration::from_secs(30);

pub(super) struct Learning {
    pub song_id: String,
    pub reference_id: String,
    pub audio: Vec<f32>,
    started: Instant,
    not_before_ms: u64,
    reply: Reply,
}

impl Learning {
    pub fn new(
        song_id: String,
        reference_id: String,
        reply: Reply,
        now: Instant,
        not_before_ms: u64,
    ) -> Self {
        Self {
            song_id,
            reference_id,
            audio: Vec::with_capacity(SAMPLES),
            started: now,
            not_before_ms,
            reply,
        }
    }
    pub fn push_frame(&mut self, pcm: &[i16], captured_at_ms: u64) -> bool {
        let duration_ms = u64::try_from(pcm.len())
            .unwrap_or(u64::MAX)
            .saturating_mul(1000)
            / 16000;
        // Capture queues can lag behind the click. Drop even a partially old frame.
        if captured_at_ms.saturating_sub(duration_ms) < self.not_before_ms {
            return false;
        }
        self.push(pcm)
    }
    pub fn push(&mut self, pcm: &[i16]) -> bool {
        self.audio.extend(
            pcm.iter()
                .take(SAMPLES - self.audio.len())
                .map(|&v| f32::from(v) / 32768.0),
        );
        self.audio.len() == SAMPLES
    }
    pub fn expired(&self, now: Instant) -> bool {
        now.duration_since(self.started) >= TIMEOUT
    }
    pub fn changed_song(&self, previous: Option<&str>, next: Option<&str>) -> bool {
        next != Some(self.song_id.as_str())
            && (next.is_some() || previous == Some(self.song_id.as_str()))
    }
    pub fn finish(self, result: Result<Option<Learned>, String>) {
        let _ = self.reply.send(result);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn job() -> (
        Learning,
        crossbeam_channel::Receiver<Result<Option<Learned>, String>>,
    ) {
        let (tx, rx) = crossbeam_channel::bounded(1);
        (
            Learning::new("new".into(), "reference".into(), tx, Instant::now(), 1000),
            rx,
        )
    }
    #[test]
    fn captures_only_new_audio_and_caps_an_oversized_final_frame() {
        let (mut job, _) = job();
        assert!(job.audio.is_empty(), "no previous song audio");
        assert!(!job.push(&vec![16384; 9 * SAMPLE_RATE]));
        assert!(job.push(&vec![-16384; 2 * SAMPLE_RATE]));
        assert_eq!(job.audio.len(), SAMPLES);
        assert!(job.audio[..9 * SAMPLE_RATE].iter().all(|&v| v == 0.5));
        assert!(job.audio[9 * SAMPLE_RATE..].iter().all(|&v| v == -0.5));
    }
    #[test]
    fn rejects_audio_captured_before_confirmation_even_if_delivered_later() {
        let (mut capture, _) = job();
        assert!(!capture.push_frame(&vec![1000; SAMPLE_RATE], 1500));
        assert!(capture.audio.is_empty());
        assert!(!capture.push_frame(&vec![2000; SAMPLE_RATE], 2000));
        assert_eq!(capture.audio.len(), SAMPLE_RATE);
        assert!(capture.audio.iter().all(|&v| v == 2000.0 / 32768.0));
    }
    #[test]
    fn interrupted_learning_reports_failure_instead_of_saving() {
        let (job, rx) = job();
        job.finish(Err("Recording stopped".into()));
        assert!(rx.recv().unwrap().is_err());
    }
    #[test]
    fn missing_audio_has_a_bounded_timeout() {
        let (job, _) = job();
        assert!(!job.expired(job.started + Duration::from_secs(29)));
        assert!(job.expired(job.started + TIMEOUT));
    }
    #[test]
    fn follows_actual_song_changes_and_ignores_previous_output_cleanup() {
        let (job, _) = job();
        assert!(!job.changed_song(Some("old"), None));
        assert!(!job.changed_song(None, Some("new")));
        assert!(job.changed_song(Some("new"), None));
        assert!(job.changed_song(Some("new"), Some("other")));
    }
    #[cfg(feature = "onnx")]
    #[test]
    #[ignore = "requires local CLEWS model and 20-second PCM recording; never uploads audio"]
    fn recorded_audio_learns_from_the_new_ten_second_capture() {
        use rhema_songmatch::{
            embedder::OnnxEmbedder,
            library::Library,
            listener::{ListenerConfig, Matcher},
            EMBED_DIM,
        };
        let model = OnnxEmbedder::load(
            std::path::Path::new(&std::env::var("MANNA_TEST_CLEWS").unwrap()),
            2,
        )
        .unwrap();
        let bytes = std::fs::read(std::env::var("MANNA_TEST_PCM_F32").unwrap()).unwrap();
        let pcm: Vec<i16> = bytes
            .chunks_exact(4)
            .map(|b| (f32::from_le_bytes(b.try_into().unwrap()).clamp(-1.0, 1.0) * 32767.0) as i16)
            .collect();
        assert!(pcm.len() >= 20 * SAMPLE_RATE);
        let (mut capture, answer) = job();
        for frame in pcm[10 * SAMPLE_RATE..20 * SAMPLE_RATE].chunks(1024) {
            capture.push(frame);
        }
        assert_eq!(capture.audio.len(), 10 * SAMPLE_RATE);
        let expected: Vec<f32> = pcm[10 * SAMPLE_RATE..20 * SAMPLE_RATE]
            .iter()
            .map(|&s| f32::from(s) / 32768.0)
            .collect();
        assert_eq!(
            capture.audio, expected,
            "only the confirmed performance is used"
        );
        let mut matcher = Matcher::new(Library::new(), ListenerConfig::default());
        let learned = matcher
            .learn_from_audio(
                &capture.song_id,
                &capture.reference_id,
                &capture.audio,
                &model,
            )
            .unwrap();
        capture.finish(Ok(learned));
        let learned = answer.recv().unwrap().unwrap().unwrap();
        assert_eq!(learned.reference.song_id, "new");
        assert_eq!(learned.reference.embeddings[0].len(), EMBED_DIM);
        assert!(learned.reference.embeddings[0]
            .iter()
            .all(|x| x.is_finite()));
        println!(
            "Recorded audio: new 10-second capture embedded successfully; no database written"
        );
    }
}
