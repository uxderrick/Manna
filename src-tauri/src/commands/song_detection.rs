//! Song detection by sound: recognise which song is being sung or played.
//!
//! The engine lives in `rhema-songmatch`; this module connects it to Manna:
//!
//! - fingerprints are stored per song in `song_fingerprints` (see
//!   `rhema_notes::song_fingerprints`), made by the operator from a
//!   recording ("prepare for detection") or learned from songs the operator
//!   confirms during a service;
//! - the capture fan-out hands every microphone frame to
//!   [`SongDetectionRuntime::feed`], which never blocks it;
//! - a worker thread runs the sound matcher; while the operator has the
//!   detections panel switched to songs, final transcripts are also matched
//!   against every song's lyrics ([`on_transcript`]). Both emit
//!   [`EVENT_SONG_MATCHES`] with the best candidates.
//!
//! In songs mode music activity ([`SongDetectionRuntime::observe_music`])
//! controls idle handling. Both speech recognition and sound matching receive
//! intact microphone audio: masking breaks the audio embedding distribution.
//!
//! The models (CLEWS `clews_int8.onnx`, about 208 MB; `YAMNet`
//! `yamnet.onnx`, 16 MB, for the gate) are not bundled yet. They are looked
//! for in the app data folder, then the resources, then (in development)
//! the checkout, under `models/songmatch/`.
#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

mod learning;
mod lyrics_cache;
use lyrics_cache::LyricsCache;
use learning::Learning;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crossbeam_channel::{Receiver, Sender, TrySendError};
use rhema_notes::{SessionDb, SongFingerprint, SongFingerprintInfo};
use rhema_songmatch::embedder::{embed_reference, Embedder};
use rhema_songmatch::gate::{GateConfig, SingingGate, SoundClassifier};
use rhema_songmatch::library::{Library, Reference, Source};
use rhema_songmatch::listener::{Learned, ListenerConfig, Matcher, Update};
use rhema_songmatch::pack::{loose_title_key, title_key, SongPack};
use rhema_songmatch::lyrics::{Position, SongLyrics, TranscriptWindow};
use rhema_songmatch::policy::{Candidate, Decision, PolicyConfig};
use rhema_songmatch::{EMBED_DIM, SAMPLE_RATE_HZ};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

/// Fingerprints made by another model are ignored, never compared.
pub const MODEL_ID: &str = "clews-dvi-int8-v1";
const MODEL_RELATIVE: &str = "models/songmatch/clews_int8.onnx";
/// The singing gate's sound classifier.
const GATE_MODEL_RELATIVE: &str = "models/songmatch/yamnet.onnx";
/// Intra-op threads for the model; leaves room for speech recognition.
const MODEL_THREADS: usize = 2;
/// About 50 s of 1024-sample frames: plenty while a check runs.
const QUEUE_FRAMES: usize = 800;
/// Shortest recording worth enrolling, in seconds.
const MIN_ENROL_S: f32 = 10.0;

pub const EVENT_SONG_MATCHES: &str = "song_matches";
/// Transcript words kept for lyrics matching (about two sung lines).
const LYRICS_WINDOW_WORDS: usize = 24;
pub const EVENT_SONG_FINGERPRINTS_CHANGED: &str = "song_fingerprints_changed";
/// Where the singing is in the song on screen (see [`set_followed_song`]).
pub const EVENT_SONG_POSITION: &str = "song_position";
/// Recent words used to place the singing within the song on screen
/// (about one sung line; older words describe where it was).
const FOLLOW_WINDOW_WORDS: usize = 10;

/// No singing for [`IDLE_AFTER`]: the panel puts its matches aside as "earlier".
pub const EVENT_SONG_IDLE: &str = "song_matches_idle";
/// Quiet (no singing) this long ends a song: the lyrics window is cleared so
/// the next song starts fresh, and the panel is told.
const IDLE_AFTER: std::time::Duration = std::time::Duration::from_secs(30);

type DbState = Mutex<SessionDb>;

enum Msg {
    Audio(Vec<i16>, u64),
    Plan(Vec<String>),
    Reset,
    Followed { previous: Option<String>, next: Option<String> },
    Reload(Library),
    Learn { song_id: String, reference_id: String, not_before_ms: u64, reply: Sender<Result<Option<Learned>, String>> },
}

struct Engine {
    embedder: Arc<dyn Embedder>,
    tx: Sender<Msg>,
}

/// Shared state; `feed` is called from the audio thread for every frame.
pub struct SongDetectionRuntime {
    listening: AtomicBool,
    engine: Mutex<Option<Engine>>,
    /// The operator switched detections to songs.
    songs_mode: AtomicBool,
    /// Every song's lyrics, with the songs' stamp it was built from. Kept
    /// when songs mode is switched off: rebuilding takes seconds in a
    /// development build, and is only needed when the songs change.
    lyrics: LyricsCache,
    window: Mutex<TranscriptWindow>,
    lyric_turn: AtomicU64,
    /// Music activity for idle handling; it never masks model inputs.
    gate: Mutex<Option<SingingGate>>,
    idle: Mutex<Idle>,
    /// The song on screen, followed verse by verse.
    followed: Mutex<Option<String>>,
    follow_window: Mutex<TranscriptWindow>,
}

/// When singing (or, without the gate, any transcript) was last heard.
#[derive(Default)]
struct Idle {
    last_heard: Option<std::time::Instant>,
    /// The panel was told; wait for singing before telling it again.
    told: bool,
}

impl Default for SongDetectionRuntime {
    fn default() -> Self {
        Self {
            listening: AtomicBool::new(false),
            engine: Mutex::new(None),
            songs_mode: AtomicBool::new(false),
            lyrics: LyricsCache::default(),
            window: Mutex::new(TranscriptWindow::new(LYRICS_WINDOW_WORDS)),
            lyric_turn: AtomicU64::new(1),
            gate: Mutex::new(None),
            idle: Mutex::new(Idle::default()),
            followed: Mutex::new(None),
            follow_window: Mutex::new(TranscriptWindow::new(FOLLOW_WINDOW_WORDS)),
        }
    }
}

impl SongDetectionRuntime {
    /// Hand a capture frame to the matcher. Never blocks: when the engine is
    /// busy or off, the frame is dropped.
    pub fn feed(&self, pcm: &[i16], captured_at_ms: u64) {
        if !self.listening.load(Ordering::Relaxed) {
            return;
        }
        if let Ok(guard) = self.engine.try_lock() {
            if let Some(engine) = guard.as_ref() {
                if let Err(TrySendError::Full(_)) = engine.tx.try_send(Msg::Audio(pcm.to_vec(), captured_at_ms)) {
                    log::debug!("[SONG] matcher behind; frame dropped");
                }
            }
        }
    }

    /// A new recording must not learn from audio left over from an old one.
    pub fn reset_audio(&self) {
        self.lyric_turn.fetch_add(1, Ordering::Relaxed);
        self.send(Msg::Reset);
    }

    /// Track music activity without masking the recording sent to either model.
    pub fn observe_music(&self, app: &AppHandle, pcm: &[i16]) {
        if !self.songs_mode.load(Ordering::Relaxed) {
            return;
        }
        let Ok(mut guard) = self.gate.lock() else { return };
        let Some(gate) = guard.as_mut() else { return };
        let was_open = gate.is_open();
        let _ = gate.push(pcm);
        let open = gate.is_open();
        drop(guard);
        if open != was_open {
            log::info!("[SONG] music activity {}", if open { "present" } else { "quiet" });
        }
        if open {
            self.heard();
        } else if self.quiet_for(IDLE_AFTER) {
            self.put_aside(app);
        }
    }

    fn heard(&self) {
        if let Ok(mut idle) = self.idle.lock() {
            idle.last_heard = Some(std::time::Instant::now());
            idle.told = false;
        }
    }

    /// Whether singing was heard, then nothing for `quiet`, and the panel
    /// has not been told yet.
    fn quiet_for(&self, quiet: std::time::Duration) -> bool {
        self.idle.lock().is_ok_and(|idle| !idle.told && idle.last_heard.is_some_and(|t| t.elapsed() >= quiet))
    }

    /// The song is over: forget its words and tell the panel.
    fn put_aside(&self, app: &AppHandle) {
        if let Ok(mut idle) = self.idle.lock() {
            idle.told = true;
        }
        if let Ok(mut window) = self.window.lock() {
            window.clear();
        }
        if let Ok(mut window) = self.follow_window.lock() {
            window.clear();
        }
        log::info!("[SONG] no singing for {} s: matches put aside", IDLE_AFTER.as_secs());
        let _ = app.emit(EVENT_SONG_IDLE, ());
    }

    fn send(&self, msg: Msg) -> bool {
        self.engine
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|e| e.tx.send(msg).is_ok()))
            .unwrap_or(false)
    }

    fn embedder(&self) -> Option<Arc<dyn Embedder>> {
        self.engine.lock().ok()?.as_ref().map(|e| Arc::clone(&e.embedder))
    }

    fn is_loaded(&self) -> bool {
        self.engine.lock().is_ok_and(|g| g.is_some())
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SongMatchItem {
    pub song_id: String,
    /// 0 to 1. Lyrics: share of the sung phrases found in the song. Sound:
    /// the lead in cohort units, scaled so the commit margin is about 0.5.
    pub score: f32,
    /// Lyrics only: the stanza being sung (stanzas in order, chorus last).
    pub stanza: Option<usize>,
    /// Lyrics only: the line most like what was heard.
    pub line: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MatchTiming {
    pub event_id: u64,
    pub emitted_at_ms: u64,
    pub lookup_ms: f64,
    pub stage: &'static str,
}

fn diagnostics_flag(value: Option<&str>) -> bool { value == Some("1") }

fn diagnostics_enabled() -> bool {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ENABLED.get_or_init(|| diagnostics_flag(std::env::var("MANNA_SONG_DIAGNOSTICS").ok().as_deref()))
}

fn match_timing(started: std::time::Instant, stage: &'static str) -> MatchTiming {
    static NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    MatchTiming {
        event_id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
        emitted_at_ms: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis().try_into().unwrap_or(u64::MAX),
        lookup_ms: started.elapsed().as_secs_f64() * 1000.0,
        stage,
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SongMatchesPayload {
    /// `lyrics` or `sound`.
    pub source: &'static str,
    /// Best first; empty means nothing matches (clear the list).
    pub matches: Vec<SongMatchItem>,
    /// The first match is confident enough to present.
    pub confident: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evidence: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finalized: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timing: Option<MatchTiming>,
}

fn sound_score(c: &Candidate) -> f32 {
    (c.z / (2.0 * PolicyConfig::default().margin)).clamp(0.0, 1.0)
}

/// A sound result worth showing: only a confident one. Its suggestions
/// rank whatever songs have recordings, so with a handful of them every
/// piece of music (or talk) "suggests" one of those few songs.
fn sound_payload(update: &Update) -> Option<SongMatchesPayload> {
    let Decision::Commit { candidate } = &update.decision else { return None };
    let item = SongMatchItem { song_id: candidate.song_id.clone(), score: sound_score(candidate), stanza: None, line: None };
    Some(SongMatchesPayload { source: "sound", matches: vec![item], confident: true, evidence: None, finalized: None, turn_id: None, timing: None })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongDetectionStatus {
    /// This build can run the model at all.
    pub supported: bool,
    pub model_path: Option<String>,
    pub loaded: bool,
    pub listening: bool,
    /// Songs with at least one fingerprint, and the fingerprint count.
    pub songs: usize,
    pub fingerprints: usize,
}

fn model_candidates(app: &AppHandle, relative: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(dir) = app.path().app_data_dir() {
        out.push(dir.join(relative));
    }
    if let Ok(dir) = app.path().resource_dir() {
        out.push(dir.join(relative));
    }
    if cfg!(debug_assertions) {
        out.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join(relative));
    }
    out
}

fn model_path(app: &AppHandle, relative: &str) -> Option<PathBuf> {
    model_candidates(app, relative).into_iter().find(|p| p.is_file())
}

#[cfg(any(feature = "onnx", feature = "songmatch-dynamic"))]
fn load_embedder(path: &std::path::Path) -> Result<Arc<dyn Embedder>, String> {
    rhema_songmatch::embedder::OnnxEmbedder::load(path, MODEL_THREADS)
        .map(|e| Arc::new(e) as Arc<dyn Embedder>)
        .map_err(|e| format!("Could not load the song detection model: {e}"))
}

#[cfg(not(any(feature = "onnx", feature = "songmatch-dynamic")))]
fn load_embedder(_path: &std::path::Path) -> Result<Arc<dyn Embedder>, String> {
    let _ = MODEL_THREADS;
    Err("Song detection is not included in this build.".into())
}

#[cfg(any(feature = "onnx", feature = "songmatch-dynamic"))]
fn load_classifier(path: &std::path::Path) -> Result<Box<dyn SoundClassifier>, String> {
    rhema_songmatch::gate::YamnetClassifier::load(path)
        .map(|c| Box::new(c) as Box<dyn SoundClassifier>)
        .map_err(|e| format!("Could not load the singing gate model: {e}"))
}

#[cfg(not(any(feature = "onnx", feature = "songmatch-dynamic")))]
fn load_classifier(_path: &std::path::Path) -> Result<Box<dyn SoundClassifier>, String> {
    Err("The singing gate is not included in this build.".into())
}

/// Load the singing gate once, and start it fresh. Without its model,
/// songs mode still works; speech recognition just hears everything.
async fn ensure_gate(app: &AppHandle) -> Result<(), String> {
    let runtime = app.state::<SongDetectionRuntime>();
    if let Some(gate) = runtime.gate.lock().map_err(|e| e.to_string())?.as_mut() {
        gate.reset();
        return Ok(());
    }
    let path = model_path(app, GATE_MODEL_RELATIVE)
        .ok_or_else(|| format!("The singing gate model is not installed ({GATE_MODEL_RELATIVE})."))?;
    let classifier = tauri::async_runtime::spawn_blocking(move || load_classifier(&path)).await.map_err(|e| e.to_string())??;
    *runtime.gate.lock().map_err(|e| e.to_string())? = Some(SingingGate::new(classifier, GateConfig::default()));
    log::info!("[SONG] singing gate ready");
    Ok(())
}

fn source_of(name: &str) -> Option<Source> {
    match name {
        "library" => Some(Source::Library),
        "operator" => Some(Source::Operator),
        "live" => Some(Source::Live),
        _ => None,
    }
}

fn source_name(source: Source) -> &'static str {
    match source {
        Source::Library => "library",
        Source::Operator => "operator",
        Source::Live => "live",
    }
}

/// The matcher's library from stored fingerprints (this model's only).
pub fn library_from(fingerprints: Vec<SongFingerprint>) -> Library {
    let mut lib = Library::new();
    for fp in fingerprints {
        let Some(source) = source_of(&fp.source) else { continue };
        if fp.embeddings.is_empty() || fp.embeddings.iter().any(|e| e.len() != EMBED_DIM) {
            log::warn!("[SONG] fingerprint {} has the wrong size; skipped", fp.id);
            continue;
        }
        lib.add(Reference { id: fp.id, song_id: fp.song_id, source, embeddings: fp.embeddings });
    }
    lib.recalibrate();
    lib
}

fn load_library(db: &DbState) -> Result<Library, String> {
    let fingerprints = db.lock().map_err(|e| e.to_string())?.list_song_fingerprints(MODEL_ID).map_err(|e| e.to_string())?;
    Ok(library_from(fingerprints))
}

fn to_stored(reference: &Reference) -> SongFingerprint {
    SongFingerprint {
        id: reference.id.clone(),
        song_id: reference.song_id.clone(),
        source: source_name(reference.source).into(),
        model: MODEL_ID.into(),
        embeddings: reference.embeddings.clone(),
    }
}

fn run_worker(app: AppHandle, embedder: Arc<dyn Embedder>, library: Library, rx: Receiver<Msg>) {
    let mut matcher = Matcher::new(library, ListenerConfig::default());
    let mut learning: Option<Learning> = None;
    loop {
        if learning.as_ref().is_some_and(|job| job.expired(std::time::Instant::now())) {
            learning.take().unwrap().finish(Err("No complete recording received within 30 seconds.".into()));
        }
        let msg = match rx.recv_timeout(std::time::Duration::from_millis(250)) {
            Ok(msg) => msg,
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => continue,
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
        };
        match msg {
            Msg::Audio(pcm, captured_at_ms) => {
                if learning.as_mut().is_some_and(|job| job.push_frame(&pcm, captured_at_ms)) {
                    let job = learning.take().unwrap();
                    let result = matcher.learn_from_audio(&job.song_id, &job.reference_id, &job.audio, embedder.as_ref()).map_err(|e| e.to_string());
                    job.finish(result);
                }
                let started = std::time::Instant::now();
                match matcher.push_i16(&pcm, embedder.as_ref()) {
                Ok(Some(update)) => {
                    let timing = diagnostics_enabled().then(|| match_timing(started, "sound"));
                    if let Some(timing) = &timing { log::info!("[SONG-PERF] sound event_id={} epoch_ms={} lookup_ms={:.2} heard_s={:.2} queued_frames={} decision={:?}", timing.event_id, timing.emitted_at_ms, timing.lookup_ms, update.heard_s, rx.len(), update.decision); }
                    if let Some(mut payload) = sound_payload(&update) {
                        payload.timing = timing;
                        let _ = app.emit(EVENT_SONG_MATCHES, payload);
                    }
                }
                Ok(None) => {}
                Err(e) => log::warn!("[SONG] check failed: {e}"),
                }
            },
            Msg::Plan(plan) => matcher.set_plan(plan),
            Msg::Reset => {
                matcher.reset();
                if let Some(job) = learning.take() { job.finish(Err("Recording or song detection stopped.".into())); }
            },
            Msg::Reload(library) => matcher.set_library(library),
            Msg::Followed { previous, next } => {
                if learning.as_ref().is_some_and(|job| job.changed_song(previous.as_deref(), next.as_deref())) {
                    learning.take().unwrap().finish(Err("The live song changed before learning finished.".into()));
                }
            }
            Msg::Learn { song_id, reference_id, not_before_ms, reply } => {
                if let Some(job) = learning.take() { job.finish(Err("Replaced by a new learning request.".into())); }
                learning = Some(Learning::new(song_id, reference_id, reply, std::time::Instant::now(), not_before_ms));
            }
        }
    }
    log::info!("[SONG] matcher stopped");
}

/// Load the model and start the matcher, once.
async fn ensure_engine(app: &AppHandle) -> Result<(), String> {
    let runtime = app.state::<SongDetectionRuntime>();
    if runtime.is_loaded() {
        return Ok(());
    }
    let path = model_path(app, MODEL_RELATIVE).ok_or_else(|| {
        "The song detection model is not installed (models/songmatch/clews_int8.onnx).".to_string()
    })?;
    let embedder = tauri::async_runtime::spawn_blocking(move || load_embedder(&path)).await.map_err(|e| e.to_string())??;
    let library = load_library(&app.state::<DbState>())?;
    let mut engine = runtime.engine.lock().map_err(|e| e.to_string())?;
    if engine.is_some() {
        return Ok(()); // loaded meanwhile by another call
    }
    let (tx, rx) = crossbeam_channel::bounded(QUEUE_FRAMES);
    let worker_app = app.clone();
    let worker_embedder = Arc::clone(&embedder);
    std::thread::Builder::new()
        .name("song-matcher".into())
        .spawn(move || run_worker(worker_app, worker_embedder, library, rx))
        .map_err(|e| e.to_string())?;
    *engine = Some(Engine { embedder, tx });
    log::info!("[SONG] song detection ready");
    Ok(())
}

/// Re-read fingerprints into a running matcher.
fn reload(runtime: &SongDetectionRuntime, db: &DbState) -> Result<(), String> {
    if runtime.is_loaded() {
        runtime.send(Msg::Reload(load_library(db)?));
    }
    Ok(())
}

fn changed(app: &AppHandle) {
    let _ = app.emit(EVENT_SONG_FINGERPRINTS_CHANGED, ());
}

#[tauri::command]
pub fn get_song_detection_status(
    app: AppHandle,
    runtime: State<'_, SongDetectionRuntime>,
    db: State<'_, DbState>,
) -> Result<SongDetectionStatus, String> {
    let info = db.lock().map_err(|e| e.to_string())?.song_fingerprint_info(None).map_err(|e| e.to_string())?;
    let mine: Vec<&SongFingerprintInfo> = info.iter().filter(|i| i.model == MODEL_ID).collect();
    let mut songs: Vec<&str> = mine.iter().map(|i| i.song_id.as_str()).collect();
    songs.sort_unstable();
    songs.dedup();
    Ok(SongDetectionStatus {
        supported: cfg!(any(feature = "onnx", feature = "songmatch-dynamic")),
        model_path: model_path(&app, MODEL_RELATIVE).map(|p| p.display().to_string()),
        loaded: runtime.is_loaded(),
        listening: runtime.listening.load(Ordering::Relaxed),
        songs: songs.len(),
        fingerprints: mine.len(),
    })
}

/// Turn listening on or off (loads the model the first time).
#[tauri::command]
pub async fn set_song_detection_listening(app: AppHandle, enabled: bool) -> Result<(), String> {
    let runtime = app.state::<SongDetectionRuntime>();
    if enabled {
        ensure_engine(&app).await?;
    }
    runtime.listening.store(enabled, Ordering::Relaxed);
    runtime.send(Msg::Reset);
    Ok(())
}

/// Song ids in the current service plan (empty: any song).
#[tauri::command]
pub fn set_song_detection_plan(runtime: State<'_, SongDetectionRuntime>, song_ids: Vec<String>) {
    runtime.send(Msg::Plan(song_ids));
}

/// Forget what has been heard (e.g. the operator moved on).
#[tauri::command]
pub fn reset_song_detection(runtime: State<'_, SongDetectionRuntime>) {
    runtime.send(Msg::Reset);
}

/// The operator confirmed `song_id` is being sung: learn from what was
/// captured after confirmation so the previous song is not enrolled. Returns whether a
/// fingerprint was kept (too little audio keeps nothing).
#[tauri::command]
pub async fn confirm_detected_song(app: AppHandle, song_id: String) -> Result<bool, String> {
    let runtime = app.state::<SongDetectionRuntime>();
    if !runtime.is_loaded() || !runtime.listening.load(Ordering::Relaxed) {
        return Ok(false);
    }
    {
        let state = app.state::<Mutex<crate::state::AppState>>();
        if !state.lock().map_err(|e| e.to_string())?.stt_active.load(Ordering::Relaxed) {
            return Err("Start transcription before learning a sound reference.".into());
        }
    }
    let (reply, answer) = crossbeam_channel::bounded(1);
    let reference_id = format!("live-{}", uuid::Uuid::new_v4());
    let not_before_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis().try_into().unwrap_or(u64::MAX);
    if !runtime.send(Msg::Learn { song_id, reference_id, not_before_ms, reply }) {
        return Ok(false);
    }
    let learned = tauri::async_runtime::spawn_blocking(move || answer.recv().map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())???;
    let Some(learned) = learned else { return Ok(false) };
    {
        let db = app.state::<DbState>();
        let db = db.lock().map_err(|e| e.to_string())?;
        db.save_song_fingerprint(&to_stored(&learned.reference)).map_err(|e| e.to_string())?;
        db.delete_song_fingerprints(&learned.dropped).map_err(|e| e.to_string())?;
    }
    log::info!("[SONG] sound reference saved: {} for {}", learned.reference.id, learned.reference.song_id);
    changed(&app);
    Ok(true)
}

/// "Prepare for detection": a recording of a song, decoded by the frontend
/// to 16 kHz mono and sent as raw little-endian `f32` bytes, with the song
/// id in the `song-id` header. Stores its fingerprint (not the audio).
#[tauri::command]
pub async fn enroll_song_audio(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<SongFingerprintInfo, String> {
    let song_id = request
        .headers()
        .get("song-id")
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.is_empty())
        .ok_or("Missing song id.")?
        .to_string();
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw audio bytes.".into());
    };
    let audio: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    #[expect(clippy::cast_precision_loss, reason = "recordings are minutes long")]
    let seconds = audio.len() as f32 / SAMPLE_RATE_HZ;
    if seconds < MIN_ENROL_S {
        return Err(format!("The recording is too short ({seconds:.0} s); use at least {MIN_ENROL_S:.0} s."));
    }
    ensure_engine(&app).await?;
    let runtime = app.state::<SongDetectionRuntime>();
    let embedder = runtime.embedder().ok_or("Song detection is not loaded.")?;
    let embeddings = tauri::async_runtime::spawn_blocking(move || embed_reference(embedder.as_ref(), &audio))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let fp = SongFingerprint {
        id: format!("operator-{}", uuid::Uuid::new_v4()),
        song_id: song_id.clone(),
        source: "operator".into(),
        model: MODEL_ID.into(),
        embeddings,
    };
    let db = app.state::<DbState>();
    let info = {
        let db = db.lock().map_err(|e| e.to_string())?;
        db.save_song_fingerprint(&fp).map_err(|e| e.to_string())?;
        db.song_fingerprint_info(Some(&song_id)).map_err(|e| e.to_string())?
    };
    reload(&runtime, &db)?;
    changed(&app);
    info.into_iter().find(|i| i.id == fp.id).ok_or_else(|| "Fingerprint was not saved.".into())
}

/// Which of this install's songs (`(id, source, title)`) a pack's song is:
/// the same title, then the same without bracketed parts ("(Live)"), then
/// one title starting with the other ("Oceans" and "Oceans ...Spirit lead
/// me", when only one song fits). The church's own copy is preferred over a
/// bundled hymnal's.
pub fn match_pack_title(title: &str, songs: &[(String, String, String)]) -> Option<String> {
    /// Shorter titles are too common to match by their start.
    const MIN_PREFIX: usize = 5;
    let pick = |found: &[&(String, String, String)]| {
        found.iter().find(|s| !BUNDLED_HYMNALS.contains(&s.1.as_str())).or(found.first()).map(|s| s.0.clone())
    };
    let key = title_key(title);
    if key.is_empty() {
        return None;
    }
    let exact: Vec<_> = songs.iter().filter(|s| title_key(&s.2) == key).collect();
    if !exact.is_empty() {
        return pick(&exact);
    }
    let loose = loose_title_key(title);
    let near: Vec<_> = songs.iter().filter(|s| !loose.is_empty() && loose_title_key(&s.2) == loose).collect();
    if !near.is_empty() {
        return pick(&near);
    }
    if key.len() < MIN_PREFIX {
        return None;
    }
    // A shortened title first ("Oceans" for "Oceans ...Spirit lead me"),
    // if it fits one song only.
    let longer: Vec<_> = songs.iter().filter(|s| title_key(&s.2).starts_with(&key)).collect();
    let distinct: std::collections::HashSet<String> = longer.iter().map(|s| title_key(&s.2)).collect();
    if distinct.len() == 1 {
        return pick(&longer);
    }
    if !longer.is_empty() {
        return None;
    }
    // Then the longest library title the pack's title continues
    // ("Holy Spirit (Bethel version)" → "Holy Spirit").
    let shorter: Vec<_> = songs
        .iter()
        .filter(|s| {
            let k = title_key(&s.2);
            k.len() >= MIN_PREFIX && key.starts_with(&k)
        })
        .collect();
    let longest = shorter.iter().map(|s| title_key(&s.2).len()).max()?;
    let best: Vec<_> = shorter.into_iter().filter(|s| title_key(&s.2).len() == longest).collect();
    pick(&best)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackMatch {
    /// Title in the pack.
    pub title: String,
    /// The song it was attached to.
    pub song_title: String,
    pub recordings: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackImportReport {
    pub matched: Vec<PackMatch>,
    /// Pack songs not in this library (add them, then import again).
    pub unmatched: Vec<String>,
    /// Songs with a recording now.
    pub sound_songs: usize,
}

/// Import a song pack (`manna-songpack build`): each song's recordings are
/// attached to the song with that title. Importing again replaces them.
#[tauri::command]
pub async fn import_song_pack(app: AppHandle, path: String) -> Result<PackImportReport, String> {
    let worker = app.clone();
    tauri::async_runtime::spawn_blocking(move || import_pack_file(&worker, std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

fn import_pack_file(app: &AppHandle, path: &std::path::Path) -> Result<PackImportReport, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let pack = SongPack::from_json(&text).map_err(|e| e.to_string())?;
    if pack.model != MODEL_ID {
        return Err(format!("This song pack was made for another version of song detection ({}).", pack.model));
    }
    let db = app.state::<DbState>();
    let songs: Vec<(String, String, String)> = db
        .lock()
        .map_err(|e| e.to_string())?
        .list_songs()
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|r| (r.0, r.1, r.3))
        .collect();
    let mut report = PackImportReport { matched: Vec::new(), unmatched: Vec::new(), sound_songs: 0 };
    for song in &pack.songs {
        let Some(song_id) = match_pack_title(&song.title, &songs) else {
            report.unmatched.push(song.title.clone());
            continue;
        };
        let song_title = songs.iter().find(|s| s.0 == song_id).map(|s| s.2.clone()).unwrap_or_default();
        let guard = db.lock().map_err(|e| e.to_string())?;
        for recording in &song.recordings {
            let embeddings = recording.embeddings().map_err(|e| e.to_string())?;
            guard
                .save_song_fingerprint(&SongFingerprint {
                    // Stable, so importing the pack again replaces, not adds.
                    id: format!("pack-{song_id}-{}", title_key(&recording.name)),
                    song_id: song_id.clone(),
                    source: "library".into(),
                    model: MODEL_ID.into(),
                    embeddings,
                })
                .map_err(|e| e.to_string())?;
        }
        drop(guard);
        report.matched.push(PackMatch { title: song.title.clone(), song_title, recordings: song.recordings.len() });
    }
    let runtime = app.state::<SongDetectionRuntime>();
    reload(&runtime, &db)?;
    changed(app);
    report.sound_songs = load_library(&db).map_or(0, |l| l.songs().len());
    log::info!(
        "[SONG] song pack {}: {} songs attached, {} not in the library",
        path.display(),
        report.matched.len(),
        report.unmatched.len()
    );
    Ok(report)
}

#[tauri::command]
pub fn list_song_fingerprints(db: State<'_, DbState>, song_id: Option<String>) -> Result<Vec<SongFingerprintInfo>, String> {
    db.lock().map_err(|e| e.to_string())?.song_fingerprint_info(song_id.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_song_fingerprint(
    app: AppHandle,
    runtime: State<'_, SongDetectionRuntime>,
    db: State<'_, DbState>,
    id: String,
) -> Result<(), String> {
    db.lock().map_err(|e| e.to_string())?.delete_song_fingerprints(&[id]).map_err(|e| e.to_string())?;
    reload(&runtime, &db)?;
    changed(&app);
    Ok(())
}

/// After songs are deleted (their fingerprints go with them).
pub fn songs_changed(app: &AppHandle) {
    let runtime = app.state::<SongDetectionRuntime>();
    let db = app.state::<DbState>();
    if let Err(e) = reload(&runtime, &db) {
        log::warn!("[SONG] reload after song change failed: {e}");
    }
    if runtime.songs_mode.load(Ordering::Relaxed) {
        if let Err(e) = ensure_lyrics(&runtime, &db) {
            log::warn!("[SONG] lyrics rebuild failed: {e}");
        }
    }
}

/// Saving can change lyrics without changing the count, timestamp or byte length.
pub(super) fn refresh_lyrics(runtime: &SongDetectionRuntime, db: &DbState) -> Result<(), String> {
    if runtime.songs_mode.load(Ordering::Relaxed) {
        runtime.lyrics.refresh(true, || load_lyrics(db))?;
    } else {
        runtime.lyrics.invalidate()?;
    }
    Ok(())
}

pub fn lyrics_changed(app: &AppHandle) {
    if let Err(error) = refresh_lyrics(&app.state::<SongDetectionRuntime>(), &app.state::<DbState>()) {
        log::warn!("[SONG] lyrics refresh failed: {error}");
    }
}

// ── Songs mode (lyrics + sound) ─────────────────────────────────────

/// A song's lyrics from its stored JSON (`stanzas`, then `chorus` last).
pub fn lyrics_of(id: String, title: String, data: &str) -> Option<SongLyrics> {
    let v: serde_json::Value = serde_json::from_str(data).ok()?;
    let lines = |s: &serde_json::Value| -> Option<Vec<String>> {
        let l: Vec<String> = s.get("lines")?.as_array()?.iter().filter_map(|x| x.as_str().map(String::from)).collect();
        (!l.is_empty()).then_some(l)
    };
    let mut stanzas: Vec<Vec<String>> = v.get("stanzas")?.as_array()?.iter().filter_map(lines).collect();
    if let Some(chorus) = v.get("chorus").and_then(lines) {
        stanzas.push(chorus);
    }
    (!stanzas.is_empty()).then_some(SongLyrics { song_id: id, title, stanzas, preferred: false })
}

/// Songs bundled with Manna; everything else is the church's own.
const BUNDLED_HYMNALS: [&str; 4] = ["ghs", "mhb", "sankey", "sda"];

/// Make sure the lyrics index matches the songs (rebuilt only when they
/// changed). Returns how many songs it holds.
fn ensure_lyrics(runtime: &SongDetectionRuntime, db: &DbState) -> Result<usize, String> {
    runtime.lyrics.refresh(false, || load_lyrics(db))
}

fn load_lyrics(db: &DbState) -> Result<(String, Vec<SongLyrics>), String> {
    let db = db.lock().map_err(|e| e.to_string())?;
    let stamp = db.songs_stamp().map_err(|e| e.to_string())?;
    let rows = db.list_songs().map_err(|e| e.to_string())?;
    drop(db);
    let songs = rows.into_iter().filter_map(|r| {
        let own = !BUNDLED_HYMNALS.contains(&r.1.as_str());
        lyrics_of(r.0, r.3, &r.5).map(|l| SongLyrics { preferred: own, ..l })
    }).collect();
    Ok((stamp, songs))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongModeStatus {
    pub enabled: bool,
    /// Songs with lyrics being matched against the transcript.
    pub lyrics_songs: usize,
    /// Sound matching is running.
    pub sound: bool,
    /// Why sound matching is off (no model, not in this build, ...).
    pub sound_note: Option<String>,
    /// Songs with a recording (sound fingerprint).
    pub sound_songs: usize,
    /// Music activity classification is available.
    pub gate: bool,
    /// Why the singing gate is off.
    pub gate_note: Option<String>,
}

/// Whether songs mode is on. Verse detection pauses while it is.
pub fn songs_mode(app: &AppHandle) -> bool {
    app.state::<SongDetectionRuntime>().songs_mode.load(Ordering::Relaxed)
}

/// Tell offline speech whether people are singing (keeps sung lines).
fn set_singing(enabled: bool) {
    #[cfg(feature = "whisper")]
    rhema_stt::whisper::set_singing(enabled);
    #[cfg(not(feature = "whisper"))]
    let _ = enabled;
}

/// The operator switched the detections panel to songs (or back). Lyrics
/// matching always works; sound matching needs the model.
#[tauri::command]
pub async fn set_song_mode(app: AppHandle, enabled: bool) -> Result<SongModeStatus, String> {
    let runtime = app.state::<SongDetectionRuntime>();
    let db = app.state::<DbState>();
    set_singing(enabled);
    if !enabled {
        runtime.songs_mode.store(false, Ordering::Relaxed);
        runtime.listening.store(false, Ordering::Relaxed);
        runtime.send(Msg::Reset);
        return Ok(SongModeStatus {
            enabled,
            lyrics_songs: 0,
            sound: false,
            sound_note: None,
            sound_songs: 0,
            gate: false,
            gate_note: None,
        });
    }
    let worker_app = app.clone();
    let lyrics_songs = tauri::async_runtime::spawn_blocking(move || ensure_lyrics(&worker_app.state::<SongDetectionRuntime>(), &worker_app.state::<DbState>())).await.map_err(|e| e.to_string())??;
    runtime.window.lock().map_err(|e| e.to_string())?.clear();
    runtime.lyric_turn.fetch_add(1, Ordering::Relaxed);
    *runtime.idle.lock().map_err(|e| e.to_string())? = Idle::default();
    // The gate is ready (or known missing) before songs mode routes audio through it.
    let gate = ensure_gate(&app).await;
    if let Err(e) = &gate {
        log::warn!("[SONG] {e}");
    }
    runtime.songs_mode.store(true, Ordering::Relaxed);

    let sound = ensure_engine(&app).await;
    if sound.is_ok() {
        runtime.listening.store(true, Ordering::Relaxed);
        runtime.send(Msg::Reset);
    }
    let sound_songs = load_library(&db).map(|l| l.songs().len()).unwrap_or(0);
    log::info!(
        "[SONG] songs mode on: {lyrics_songs} songs by lyrics, sound {}, singing gate {}",
        if sound.is_ok() { "on" } else { "off" },
        if gate.is_ok() { "on" } else { "off" }
    );
    Ok(SongModeStatus {
        enabled,
        lyrics_songs,
        sound: sound.is_ok(),
        sound_note: sound.err(),
        sound_songs,
        gate: gate.is_ok(),
        gate_note: gate.err(),
    })
}

/// Interim words are replaceable suggestions: do not append them to history
/// or move the followed song before speech recognition finalizes the line.
pub fn on_partial_transcript(app: &AppHandle, transcript: &str) {
    let runtime = app.state::<SongDetectionRuntime>();
    if !runtime.songs_mode.load(Ordering::Relaxed) {
        return;
    }
    if let Some(payload) = lyrics_payload_kind(&runtime, transcript, false) {
        let _ = app.emit(EVENT_SONG_MATCHES, payload);
    }
}

/// A final transcript segment: in songs mode, match it (with the previous
/// few) against every song's lyrics.
pub fn on_transcript(app: &AppHandle, transcript: &str) {
    let runtime = app.state::<SongDetectionRuntime>();
    if !runtime.songs_mode.load(Ordering::Relaxed) {
        return;
    }
    // Without the singing gate, a long gap between transcripts ends the song.
    let gated = runtime.gate.lock().is_ok_and(|g| g.is_some());
    if !gated {
        if runtime.quiet_for(IDLE_AFTER) {
            runtime.put_aside(app);
        }
        runtime.heard();
    }
    if let Some(position) = follow_position(&runtime, transcript) {
        let _ = app.emit(EVENT_SONG_POSITION, position);
    }
    let Some(payload) = lyrics_payload(&runtime, transcript) else { return };
    let _ = app.emit(EVENT_SONG_MATCHES, payload);
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SongPositionPayload {
    pub song_id: String,
    #[serde(flatten)]
    pub position: Position,
}

/// Where the singing is in the followed song, if one is on screen.
fn follow_position(runtime: &SongDetectionRuntime, transcript: &str) -> Option<SongPositionPayload> {
    let song_id = runtime.followed.lock().ok()?.clone()?;
    let recent = runtime.follow_window.lock().ok()?.push(transcript);
    let index = runtime.lyrics.snapshot()?;
    let position = index.locate(&song_id, &recent)?;
    log::debug!(
        "[SONG] following: stanza {} line {}/{} {:.0}%{} (heard \"{recent}\")",
        position.stanza + 1,
        position.line + 1,
        position.lines,
        position.score * 100.0,
        if position.confident { " sure" } else { "" }
    );
    Some(SongPositionPayload { song_id, position })
}

/// The song now on screen (or none): its verses are followed as they are
/// sung, reported as [`EVENT_SONG_POSITION`].
#[tauri::command]
pub fn set_followed_song(app: AppHandle, song_id: Option<String>) -> Result<(), String> {
    let runtime = app.state::<SongDetectionRuntime>();
    let mut followed = runtime.followed.lock().map_err(|e| e.to_string())?;
    if *followed != song_id {
        runtime.follow_window.lock().map_err(|e| e.to_string())?.clear();
        log::info!("[SONG] following {}", song_id.as_deref().unwrap_or("no song"));
        let previous = std::mem::replace(&mut *followed, song_id.clone());
        drop(followed);
        runtime.send(Msg::Followed { previous, next: song_id });
    }
    Ok(())
}

fn lyrics_payload(runtime: &SongDetectionRuntime, transcript: &str) -> Option<SongMatchesPayload> {
    lyrics_payload_kind(runtime, transcript, true)
}

fn lyrics_payload_kind(runtime: &SongDetectionRuntime, transcript: &str, finalized: bool) -> Option<SongMatchesPayload> {
    let turn_id = if finalized { runtime.lyric_turn.fetch_add(1, Ordering::Relaxed) } else { runtime.lyric_turn.load(Ordering::Relaxed) };
    let text = {
        let mut window = runtime.window.lock().ok()?;
        if finalized { window.push(transcript) } else { window.clone().push(transcript) }
    };
    let started = std::time::Instant::now();
    let index = runtime.lyrics.snapshot()?;
    let recent = TranscriptWindow::new(LYRICS_WINDOW_WORDS).push(transcript);
    let result = index.search_recent(&text, &recent);
    if let Some(top) = result.matches.first().filter(|_| diagnostics_enabled()) {
        log::info!(
            "[SONG] lyrics: \"{}\" {:.0}%{} (heard \"{text}\", line \"{}\")",
            top.title,
            top.score * 100.0,
            if !finalized { " interim" } else if result.confident { " likely" } else { "" },
            top.line
        );
    }
    let matches: Vec<SongMatchItem> = result
        .matches
        .into_iter()
        .map(|m| SongMatchItem { song_id: m.song_id, score: m.score, stanza: Some(m.stanza), line: Some(m.line) })
        .collect();
    let timing = diagnostics_enabled().then(|| match_timing(started, if finalized { "lyrics-final" } else { "lyrics-interim" }));
    if let Some(timing) = &timing { log::info!("[SONG-PERF] lyrics event_id={} epoch_ms={} stage={} lookup_ms={:.2} confident={} top={:?}", timing.event_id, timing.emitted_at_ms, timing.stage, timing.lookup_ms, finalized && result.confident, matches.first().map(|m| (&m.song_id, m.score))); }
    Some(SongMatchesPayload { source: "lyrics", matches, confident: finalized && result.confident, evidence: Some(recent), finalized: Some(finalized), turn_id: Some(turn_id), timing })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_require_explicit_opt_in() {
        for value in [None, Some(""), Some("0"), Some("true")] { assert!(!diagnostics_flag(value)); }
        assert!(diagnostics_flag(Some("1")));
    }

    #[test]
    fn saves_and_equal_length_edits_refresh_the_active_index() {
        let db = Mutex::new(SessionDb::open(std::path::Path::new(":memory:")).unwrap());
        let runtime = SongDetectionRuntime::default();
        runtime.songs_mode.store(true, Ordering::Relaxed);
        ensure_lyrics(&runtime, &db).unwrap();
        let first = r#"{"stanzas":[{"lines":["Bright stars shining in the evening sky"]}]}"#;
        let second = r#"{"stanzas":[{"lines":["Gentle waves rolling on the golden sand"]}]}"#;
        assert_eq!(first.len(), second.len(), "exercise byte-count stamp collisions");
        db.lock().unwrap().save_song("new", "custom", None, "New song", None, first, 0).unwrap();
        refresh_lyrics(&runtime, &db).unwrap();
        assert_eq!(lyrics_payload(&runtime, "bright stars shining in the evening sky").unwrap().matches[0].song_id, "new");
        db.lock().unwrap().save_song("new", "custom", None, "New song", None, second, 0).unwrap();
        refresh_lyrics(&runtime, &db).unwrap();
        runtime.window.lock().unwrap().clear();
        assert_eq!(lyrics_payload(&runtime, "gentle waves rolling on the golden sand").unwrap().matches[0].song_id, "new");
        assert!(lyrics_payload(&runtime, "bright stars shining in the evening sky").unwrap().matches.is_empty());
    }

    #[test]
    fn content_import_updates_active_detection_without_reviving_old_evidence() {
        assert_import_refresh(false);
    }

    #[test]
    fn service_import_updates_active_detection_without_reviving_old_evidence() {
        assert_import_refresh(true);
    }

    fn assert_import_refresh(service: bool) {
        use rhema_notes::import::{ImportedSong, ParsedSource, Section, SectionKind, SOURCE_CCLI};
        let db = Mutex::new(SessionDb::open(std::path::Path::new(":memory:")).unwrap());
        let runtime = SongDetectionRuntime::default();
        runtime.songs_mode.store(true, Ordering::Relaxed);
        ensure_lyrics(&runtime, &db).unwrap();
        let parsed = |line: &str| {
            let song = ImportedSong { id: "import-test".into(), source: SOURCE_CCLI,
                title: "Imported song".into(), author: None,
                sections: vec![Section { kind: SectionKind::Verse, lines: vec![line.into()] }] };
            if service {
                ParsedSource { services: vec![rhema_notes::import::ImportedService {
                    origin: Some("test-service".into()), name: "Sunday".into(), source: SOURCE_CCLI,
                    items: vec![rhema_notes::import::ServiceItem::Song(song)],
                }], ..Default::default() }
            } else {
                ParsedSource { songs: vec![song], ..Default::default() }
            }
        };
        let first = "Bright stars shining in the evening sky";
        let second = "Gentle waves rolling on the golden sand";
        let report = super::super::content_import::import_songs_and_refresh(&db, &runtime, parsed(first), false).unwrap();
        assert_eq!(report.imported, 1);
        assert_eq!(lyrics_payload(&runtime, first).unwrap().matches[0].song_id, "import-test");
        runtime.window.lock().unwrap().clear();
        let report = super::super::content_import::import_songs_and_refresh(&db, &runtime, parsed(second), true).unwrap();
        assert_eq!(report.updated, 1);
        assert!(lyrics_payload(&runtime, first).unwrap().matches.is_empty());
        runtime.window.lock().unwrap().clear();
        assert_eq!(lyrics_payload(&runtime, second).unwrap().matches[0].song_id, "import-test");
        // Imports while Songs mode is off must invalidate the prior snapshot too.
        runtime.songs_mode.store(false, Ordering::Relaxed);
        super::super::content_import::import_songs_and_refresh(&db, &runtime, parsed(first), true).unwrap();
        runtime.songs_mode.store(true, Ordering::Relaxed);
        ensure_lyrics(&runtime, &db).unwrap();
        runtime.window.lock().unwrap().clear();
        assert_eq!(lyrics_payload(&runtime, first).unwrap().matches[0].song_id, "import-test");
    }

    fn fp(id: &str, source: &str, dim: usize) -> SongFingerprint {
        SongFingerprint {
            id: id.into(),
            song_id: "oceans".into(),
            source: source.into(),
            model: MODEL_ID.into(),
            embeddings: vec![vec![0.1; dim]],
        }
    }

    #[test]
    fn library_skips_bad_fingerprints() {
        let lib = library_from(vec![
            fp("ok", "operator", EMBED_DIM),
            fp("live", "live", EMBED_DIM),
            fp("short", "operator", 3),
            fp("odd", "guess", EMBED_DIM),
        ]);
        let ids: Vec<&str> = lib.references().iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["ok", "live"]);
        assert_eq!(lib.references()[1].source, Source::Live);
    }

    #[test]
    fn stored_form_round_trips_the_source() {
        for s in [Source::Library, Source::Operator, Source::Live] {
            assert_eq!(source_of(source_name(s)), Some(s));
        }
        let r = Reference { id: "x".into(), song_id: "y".into(), source: Source::Live, embeddings: vec![vec![1.0]] };
        let stored = to_stored(&r);
        assert_eq!((stored.source.as_str(), stored.model.as_str()), ("live", MODEL_ID));
    }

    #[test]
    fn lyrics_come_from_stored_song_json() {
        let data = r#"{"stanzas":[{"id":"1","kind":"verse","lines":["Amazing grace how sweet the sound","That saved a wretch like me"]},{"id":"2","kind":"verse","lines":[]}],"chorus":{"id":"c","kind":"chorus","lines":["Chorus line"]},"autoChorus":true}"#;
        let l = lyrics_of("ag".into(), "Amazing Grace".into(), data).unwrap();
        assert_eq!(l.stanzas.len(), 2, "empty stanza dropped, chorus last");
        assert_eq!(l.stanzas[1], ["Chorus line"]);
        assert!(lyrics_of("x".into(), "X".into(), "not json").is_none());
        assert!(lyrics_of("x".into(), "X".into(), r#"{"stanzas":[],"chorus":null}"#).is_none());
    }

    #[test]
    fn transcripts_are_matched_only_with_an_index() {
        let runtime = SongDetectionRuntime::default();
        assert!(lyrics_payload(&runtime, "amazing grace how sweet the sound").is_none());
        let song = lyrics_of(
            "ag".into(),
            "Amazing Grace".into(),
            r#"{"stanzas":[{"lines":["Amazing grace how sweet the sound","That saved a wretch like me"]}]}"#,
        )
        .unwrap();
        runtime.lyrics.refresh(true, || Ok((String::new(), vec![song]))).unwrap();
        let p = lyrics_payload(&runtime, "amazing grace how sweet").unwrap();
        assert_eq!(p.source, "lyrics");
        assert_eq!(p.matches[0].song_id, "ag");
        let p = lyrics_payload(&runtime, "the sound that saved a wretch like me").unwrap();
        assert!(p.confident, "two lines heard across segments");
    }

    fn transition_runtime() -> SongDetectionRuntime {
        let runtime = SongDetectionRuntime::default();
        let songs = vec![
            SongLyrics { song_id: "lifted".into(), title: "Oh be lifted".into(), stanzas: vec![vec!["Above all other gods we lay our crowns and worship you".into()]], preferred: true },
            SongLyrics { song_id: "need".into(), title: "All I need is you".into(), stanzas: vec![vec!["All I need is you Lord all I need is you".into()]], preferred: true },
        ];
        runtime.lyrics.refresh(true, || Ok((String::new(), songs))).unwrap();
        runtime
    }

    #[test]
    fn lyric_turn_changes_after_finalization_and_recording_reset() {
        let runtime = transition_runtime();
        let text = "above all other gods we lay our crowns and worship you";
        let partial = lyrics_payload_kind(&runtime, text, false).unwrap();
        let final_line = lyrics_payload_kind(&runtime, text, true).unwrap();
        let next = lyrics_payload_kind(&runtime, text, false).unwrap();
        assert_eq!(partial.turn_id, final_line.turn_id);
        assert_ne!(next.turn_id, partial.turn_id);
        assert_eq!(partial.finalized, Some(false));
        assert_eq!(final_line.finalized, Some(true));
        runtime.reset_audio();
        assert_ne!(lyrics_payload_kind(&runtime, text, false).unwrap().turn_id, next.turn_id);
    }

    #[test]
    fn interim_lyrics_suggest_before_the_final_line() {
        let runtime = transition_runtime();
        let early = lyrics_payload_kind(&runtime, "above all other gods we lay our crowns and worship you", false).unwrap();
        assert_eq!(early.matches[0].song_id, "lifted");
        assert!(!early.confident, "interim recognition is a suggestion until finalized");
    }

    #[test]
    fn revised_interim_lyrics_do_not_accumulate_in_history() {
        let runtime = transition_runtime();
        lyrics_payload_kind(&runtime, "above all other gods", false);
        lyrics_payload_kind(&runtime, "above all other gods we lay our crowns", false);
        assert!(runtime.window.lock().unwrap().text().is_empty(), "interim replacements must not be appended");
        let final_line = "all I need is you Lord all I need is you";
        let result = lyrics_payload(&runtime, final_line).unwrap();
        assert_eq!(result.matches[0].song_id, "need");
        assert!(result.confident);
        assert_eq!(runtime.window.lock().unwrap().text(), final_line.to_lowercase());
    }

    #[test]
    fn lyrics_transition_prefers_the_new_song() {
        let runtime = transition_runtime();
        let first = lyrics_payload(&runtime, "above all other gods we lay our crowns and worship you").unwrap();
        assert!(first.confident);
        let next = lyrics_payload(&runtime, "all I need is you").unwrap();
        assert_eq!(next.matches[0].song_id, "need", "old exact lyrics must not keep winning");
        assert!(!next.matches.iter().any(|m| m.song_id == "lifted"), "old song has no fresh lyric evidence");
    }

    #[test]
    fn lyrics_transition_clears_old_match_during_unrelated_speech() {
        let runtime = transition_runtime();
        lyrics_payload(&runtime, "above all other gods we lay our crowns and worship you");
        let next = lyrics_payload(&runtime, "please check the microphone settings before the meeting").unwrap();
        assert!(next.matches.is_empty(), "old lyrics must not survive unrelated speech: {next:?}");
        assert!(!next.confident);
    }

    #[test]
    fn the_followed_song_reports_where_the_singing_is() {
        let runtime = SongDetectionRuntime::default();
        let song = lyrics_of(
            "ag".into(),
            "Amazing Grace".into(),
            r#"{"stanzas":[{"lines":["Amazing grace how sweet the sound","That saved a wretch like me"]},
                {"lines":["Twas grace that taught my heart to fear","And grace my fears relieved"]}]}"#,
        )
        .unwrap();
        runtime.lyrics.refresh(true, || Ok((String::new(), vec![song]))).unwrap();
        assert!(follow_position(&runtime, "twas grace that taught my heart").is_none(), "no song followed");
        *runtime.followed.lock().unwrap() = Some("ag".into());
        let p = follow_position(&runtime, "twas grace that taught my heart to fear").unwrap();
        assert_eq!((p.song_id.as_str(), p.position.stanza, p.position.line), ("ag", 1, 0));
        assert!(p.position.confident);
        let json = serde_json::to_value(&p).unwrap();
        assert_eq!(json["songId"], "ag");
        assert_eq!(json["stanza"], 1, "position fields sit beside the song id");
    }

    #[test]
    fn pack_titles_find_the_right_song() {
        let song = |id: &str, source: &str, title: &str| (id.to_string(), source.to_string(), title.to_string());
        let songs = vec![
            song("sda-100", "sda", "Great Is Thy Faithfulness"),
            song("ew-9", "easyworship", "Great is thy faithfulness"),
            song("ew09-476", "easyworship", "Oceans ...Spirit lead me where my trust is without"),
            song("ew09-466", "easyworship", "What a beautiful Name it is"),
            song("ew09-1", "easyworship", "Holy Spirit"),
            song("ew09-2", "easyworship", "Holy Spirit You Are Welcome Here"),
            song("ew09-3", "easyworship", "Holy Spirit Come"),
        ];
        assert_eq!(match_pack_title("Great Is Thy Faithfulness", &songs).as_deref(), Some("ew-9"), "the church's own copy");
        assert_eq!(match_pack_title("Oceans", &songs).as_deref(), Some("ew09-476"));
        assert_eq!(match_pack_title("What a Beautiful Name", &songs).as_deref(), Some("ew09-466"));
        assert_eq!(match_pack_title("Holy Spirit (Live)", &songs).as_deref(), Some("ew09-1"));
        assert_eq!(match_pack_title("Holy Spirit You", &songs).as_deref(), Some("ew09-2"));
        assert_eq!(match_pack_title("Holy Spirit Bethel Version", &songs).as_deref(), Some("ew09-1"));
        assert_eq!(match_pack_title("Holy Spirit Co", &songs).as_deref(), Some("ew09-3"));
        assert_eq!(match_pack_title("Holy", &songs), None, "too short to guess");
        assert_eq!(match_pack_title("Man of Your Word", &songs), None);
    }

    #[test]
    fn only_confident_sound_decisions_become_matches() {
        let c = Candidate { song_id: "s".into(), z: 2.5, similarity: 0.3, in_plan: true };
        let u = Update { heard_s: 8.0, decision: Decision::Commit { candidate: c.clone() }, new_commit: true };
        let p = sound_payload(&u).unwrap();
        assert!(p.confident);
        assert!((p.matches[0].score - 0.5).abs() < 1e-6);
        let quiet = Update { heard_s: 0.0, decision: Decision::Listening, new_commit: false };
        assert!(sound_payload(&quiet).is_none());
        // With two songs recorded, any music "suggests" one of them: not shown.
        let guess = Update { heard_s: 8.0, decision: Decision::Suggest { candidates: vec![c] }, new_commit: false };
        assert!(sound_payload(&guess).is_none());
    }
}
