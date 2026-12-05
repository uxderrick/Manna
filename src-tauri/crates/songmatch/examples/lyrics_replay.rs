//! Replay a local JSON dataset without audio, models, a database, or cloud calls.
use rhema_songmatch::lyrics::{LyricsConfig, LyricsIndex, SongLyrics, TranscriptWindow};
use serde::Deserialize;

#[derive(Deserialize)]
struct Dataset {
    songs: Vec<Song>,
    #[serde(default)]
    transcripts: Vec<Line>,
    #[serde(default)]
    negative: Vec<Line>,
}
#[derive(Deserialize)]
struct Song {
    song_id: String,
    title: String,
    stanzas: Vec<Vec<String>>,
    #[serde(default)]
    preferred: bool,
}
#[derive(Deserialize)]
struct Line {
    text: String,
    #[serde(default)]
    expected: String,
    /// An observed recording boundary or idle reset, never an expected label.
    #[serde(default)]
    reset: bool,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args()
        .nth(1)
        .ok_or("Usage: lyrics_replay DATASET.json [--stress]")?;
    let data: Dataset = serde_json::from_slice(&std::fs::read(path)?)?;
    let index = LyricsIndex::new(
        data.songs
            .into_iter()
            .map(|s| SongLyrics {
                song_id: s.song_id,
                title: s.title,
                stanzas: s.stanzas,
                preferred: s.preferred,
            })
            .collect(),
        LyricsConfig::default(),
    );
    if std::env::args().any(|a| a == "--stress") {
        for n in [24, 96, 384] {
            let text = (0..n)
                .map(|i| ["glory", "to", "god", "the", "lord", "is", "good", "forever"][i % 8])
                .collect::<Vec<_>>()
                .join(" ");
            let bounded = TranscriptWindow::new(24).push(&text);
            let began = std::time::Instant::now();
            let result = index.search_recent(&bounded, &bounded);
            println!(
                "words={n} retained={} lookup_ms={:.2} matches={}",
                bounded.split_whitespace().count(),
                began.elapsed().as_secs_f64() * 1000.0,
                result.matches.len()
            );
            assert_eq!(bounded.split_whitespace().count(), 24);
        }
    } else {
        let mut window = TranscriptWindow::new(24);
        for line in data.transcripts.into_iter().chain(data.negative) {
            if line.reset {
                window.clear();
            }
            let bounded = window.push(&line.text);
            let fresh = TranscriptWindow::new(24).push(&line.text);
            let began = std::time::Instant::now();
            let result = index.search_recent(&bounded, &fresh);
            let correct = if line.expected.is_empty() {
                result.matches.is_empty()
            } else {
                result.matches.first().is_some_and(|m| {
                    m.song_id == line.expected || index.are_copies(&m.song_id, &line.expected)
                })
            };
            println!(
                "expected={} correct={correct} confident={} retained_words={} lookup_ms={:.2}",
                line.expected,
                result.confident,
                bounded.split_whitespace().count(),
                began.elapsed().as_secs_f64() * 1000.0
            );
            if !correct {
                return Err(format!("Unexpected match for {}", line.expected).into());
            }
        }
    }
    Ok(())
}
