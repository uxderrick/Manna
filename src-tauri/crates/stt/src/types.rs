use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Word {
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub confidence: f64,
    pub punctuated_word: Option<String>,
}

#[derive(Debug, Clone)]
pub enum TranscriptEvent {
    Partial {
        transcript: String,
        words: Vec<Word>,
        timing: Option<crate::timing::TranscriptTiming>,
    },
    Final {
        transcript: String,
        words: Vec<Word>,
        timing: Option<crate::timing::TranscriptTiming>,
        confidence: f64,
        speech_final: bool,
    },
    UtteranceEnd,
    SpeechStarted,
    Error(String),
    Connected,
    /// Transient disconnect — the provider is about to reconnect automatically.
    /// Do not tear down UI transcription state on this event.
    Reconnecting,
    Disconnected,
}

#[derive(Debug, Clone)]
pub struct SttConfig {
    pub api_key: String,
    pub model: String,
    pub sample_rate: u32,
    pub encoding: String,
    pub language: Option<String>,
    /// Capture may forward live audio after the provider opens this startup gate.
    pub audio_ready: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    pub timing: Option<std::sync::Arc<crate::timing::TimingSession>>,
}

impl Default for SttConfig {
    fn default() -> Self {
        Self {
            api_key: String::new(),
            model: "nova-3".to_string(),
            sample_rate: 16000,
            encoding: "linear16".to_string(),
            language: None,
            timing: None,
            audio_ready: None,
        }
    }
}
