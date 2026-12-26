//! Startup resource installation and the health result shown to the operator.
use crate::resource_store::ResourceStore;
use rhema_bible::BibleDb;
use serde::Serialize;
use std::{path::Path, sync::Mutex};
use tauri::Manager;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceHealth {
    pub directory: String,
    pub bible_ready: bool,
    pub semantic_ready: bool,
    pub quotation_ready: bool,
    pub issues: Vec<String>,
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]
pub fn get_resource_health(health: tauri::State<'_, ResourceHealth>) -> ResourceHealth {
    health.inner().clone()
}

pub fn prepare(app: &tauri::App) -> ResourceHealth {
    let data = match app.path().app_data_dir() {
        Ok(path) => path,
        Err(error) => {
            return ResourceHealth {
                issues: vec![format!("Manna cannot open its data folder: {error}")],
                ..ResourceHealth::default()
            }
        }
    };
    let bundle = app.path().resource_dir().ok();
    let development = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let source = bundle
        .as_deref()
        .filter(|p| p.join("standard-package.json").is_file() || p.join("data/rhema.db").is_file())
        .or_else(|| {
            (cfg!(debug_assertions) && development.join("data/rhema.db").is_file())
                .then_some(development.as_path())
        });
    let store = ResourceStore::prepare(&data, source).unwrap_or_else(|error| {
        ResourceStore::unavailable(data.join("resources/unavailable"), error)
    });
    let health = ResourceHealth {
        directory: store.root.display().to_string(),
        issues: store.issues.clone(),
        ..ResourceHealth::default()
    };
    app.manage(store);
    health
}

/// Opening `SQLite` alone does not detect an empty database or missing Bible tables.
// This optional file lives outside signed resource packs. Only accept the reviewed edition.
pub fn load_local_cev(db: &mut BibleDb, data: &Path) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let path = data.join("CEV.json");
    let metadata = match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
        Ok(m) => m,
    };
    if !metadata.is_file() || metadata.len() != 7_019_807 {
        return Err("unexpected CEV file".into());
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    if format!("{:x}", Sha256::digest(&bytes)) != "e770b6b2509178c40ecb94bfbf2289c8ccfbc3cc065f4489789728bb7cfee7e9" {
        return Err("CEV file failed integrity check".into());
    }
    db.load_local_cev(&bytes).map_err(|e| e.to_string())?;
    log::info!("Local CEV loaded");
    Ok(())
}

pub fn checked_bible(path: &Path) -> Result<BibleDb, String> {
    let bible = BibleDb::open(path).map_err(|e| e.to_string())?;
    let translations = bible.list_translations().map_err(|e| e.to_string())?;
    if translations.is_empty() {
        return Err("No Bible translations were found".into());
    }
    for translation in translations.iter().filter(|t| t.is_downloaded) {
        let books = bible
            .list_books(translation.id)
            .map_err(|e| e.to_string())?;
        let book = books
            .first()
            .ok_or_else(|| format!("{} has no books", translation.abbreviation))?;
        let chapter = bible
            .get_chapter(translation.id, book.book_number, 1)
            .map_err(|e| e.to_string())?;
        if chapter.is_empty() {
            return Err(format!(
                "{} has no readable verses",
                translation.abbreviation
            ));
        }
    }
    if !translations.iter().any(|t| t.is_downloaded) {
        return Err("No downloaded Bible translations were found".into());
    }
    Ok(bible)
}

pub fn finish(app: &tauri::App, mut health: ResourceHealth) {
    let state = app.state::<Mutex<crate::state::AppState>>();
    if let Ok(state) = state.lock() {
        health.bible_ready = state.bible_db.is_some();
        health.quotation_ready = state.quotation_matcher.is_ready();
        if let Ok(pipeline) = state.detection_pipeline.lock() {
            health.semantic_ready = pipeline.has_semantic();
        }
    }
    if !health.bible_ready {
        health.issues.push(
            "Bible files could not be loaded. Restore them from your Manna installer.".into(),
        );
    }
    if health.bible_ready && !health.quotation_ready {
        health.issues.push("Scripture quotation matching is unavailable. Restore the Bible database from your Manna installer.".into());
    }
    if cfg!(feature = "onnx") && !health.semantic_ready {
        health.issues.push("Offline scripture detection is unavailable. Restore the detection files from your Manna installer.".into());
    }
    if cfg!(feature = "whisper") && crate::commands::stt::local::model_path(app.handle()).is_err() {
        health.issues.push("The offline speech model is missing. Restore it from your installer, or select a cloud speech provider in Settings.".into());
    }
    for issue in &health.issues {
        log::warn!("[resources] {issue}");
    }
    log::info!(
        "[resources] startup check: bible_ready={} semantic_ready={} directory={}",
        health.bible_ready,
        health.semantic_ready,
        health.directory
    );
    app.manage(health);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_empty_sqlite_file_is_not_a_ready_bible() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("empty.db");
        std::fs::write(&path, []).unwrap();
        assert!(checked_bible(&path).is_err());
    }
    #[test]
    fn a_missing_bible_is_not_created_by_the_startup_check() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("missing.db");
        assert!(checked_bible(&path).is_err());
        assert!(!path.exists());
    }
    #[test]
    fn copied_wal_mode_bibles_are_readable_before_any_writable_open() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source.db");
        let db = rusqlite::Connection::open(&source).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;
            CREATE TABLE translations (id INTEGER, abbreviation TEXT, title TEXT, language TEXT, is_copyrighted INTEGER, is_downloaded INTEGER);
            INSERT INTO translations VALUES (1, 'KJV', 'King James Version', 'en', 0, 1);
            CREATE TABLE books (id INTEGER, translation_id INTEGER, book_number INTEGER, name TEXT, abbreviation TEXT, testament TEXT);
            INSERT INTO books VALUES (1, 1, 1, 'Genesis', 'Gen', 'OT');
            CREATE TABLE verses (id INTEGER, translation_id INTEGER, book_number INTEGER, book_name TEXT, book_abbreviation TEXT, chapter INTEGER, verse INTEGER, text TEXT);
            INSERT INTO verses VALUES (1, 1, 1, 'Genesis', 'Gen', 1, 1, 'In the beginning');").unwrap();
        drop(db);
        let copy = temp.path().join("copied.db");
        std::fs::copy(source, &copy).unwrap();
        assert!(checked_bible(&copy).is_ok());
    }
}
