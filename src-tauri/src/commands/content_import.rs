//! Import songs, custom slides, services and Bibles from other worship
//! software (OpenLP, EasyWorship, ProPresenter, CCLI SongSelect, Bible XML).
//!
//! Parsing lives in `rhema_notes::import` (songs, slides, services) and
//! `rhema_bible` (Bibles). This module finds default library locations,
//! works out what each chosen file or folder contains, and writes it.

// Product names (OpenLP, EasyWorship, ProPresenter) read as code to this lint.
#![allow(clippy::doc_markdown)]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rhema_notes::import::{ccli, easyworship, openlp, openlp_service, propresenter, ImportReport, ParsedSource};
use rhema_notes::SessionDb;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::state::AppState;

type DbState = Mutex<SessionDb>;

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DetectedSource {
    /// `"openlp"`, `"easyworship"` or `"propresenter"`.
    pub kind: &'static str,
    pub path: String,
    /// Short human label, e.g. the EasyWorship profile or ProPresenter library.
    pub label: String,
    /// What was found, e.g. `["175 songs", "4 Bibles"]`.
    pub contents: Vec<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContentImportResult {
    pub report: ImportReport,
    pub bibles: Vec<rhema_bible::BibleImportReport>,
}

fn push_unique(out: &mut Vec<PathBuf>, path: Option<PathBuf>) {
    if let Some(p) = path {
        if !out.contains(&p) {
            out.push(p);
        }
    }
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

// ------------------------------------------------------------- detection

/// OpenLP's own folder (`…/openlp`), which holds `Data/songs`, `Data/bibles`…
fn openlp_roots() -> Vec<PathBuf> {
    let mut bases = Vec::new();
    push_unique(&mut bases, dirs::data_dir());
    push_unique(&mut bases, dirs::data_local_dir());
    bases.into_iter().map(|b| b.join("openlp")).filter(|p| openlp_data_dir(p).is_some()).collect()
}

/// The `Data` folder of an OpenLP root, or the folder itself when the user
/// picked `Data` directly.
fn openlp_data_dir(path: &Path) -> Option<PathBuf> {
    let looks_like_data = |d: &Path| d.join("songs/songs.sqlite").is_file()
        || d.join("custom/custom.sqlite").is_file()
        || !files_with_ext(&d.join("bibles"), &["sqlite"]).is_empty();
    ["Data", "data"]
        .iter()
        .map(|d| path.join(d))
        .chain(std::iter::once(path.to_path_buf()))
        .find(|d| looks_like_data(d))
}

fn sqlite_tables(path: &Path) -> BTreeSet<String> {
    let Ok(conn) = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
    else {
        return BTreeSet::new();
    };
    conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .and_then(|mut s| s.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<BTreeSet<_>, _>>())
        .unwrap_or_default()
}

fn count_rows(path: &Path, table: &str) -> usize {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .and_then(|c| c.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get::<_, i64>(0)))
        .ok()
        .and_then(|n| usize::try_from(n).ok())
        .unwrap_or(0)
}

fn files_with_ext(dir: &Path, exts: &[&str]) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().and_then(|e| e.to_str()).is_some_and(|e| exts.contains(&e.to_lowercase().as_str())))
        .collect();
    out.sort();
    out
}

fn openlp_contents(data: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let songs = count_rows(&data.join("songs/songs.sqlite"), "songs");
    if songs > 0 {
        out.push(plural(songs, "song", "songs"));
    }
    let custom = count_rows(&data.join("custom/custom.sqlite"), "custom_slide");
    if custom > 0 {
        out.push(plural(custom, "custom slide", "custom slides"));
    }
    let bibles = files_with_ext(&data.join("bibles"), &["sqlite"]).len();
    if bibles > 0 {
        out.push(plural(bibles, "Bible", "Bibles"));
    }
    out
}

fn easyworship_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(docs) = dirs::document_dir() {
        // macOS/Linux copies of a backup, and per-user Windows installs.
        push_unique(&mut roots, Some(docs.join("EasyWorship")));
        push_unique(&mut roots, Some(docs.join("Softouch").join("EasyWorship")));
    }
    // Default Windows install keeps data in the Public documents folder.
    if let Some(public) = std::env::var_os("PUBLIC") {
        push_unique(&mut roots, Some(PathBuf::from(public).join("Documents").join("Softouch").join("EasyWorship")));
    }
    roots
}

/// Label for an EasyWorship data dir: its profile folder (first component
/// below the root), falling back to the folder name.
fn ew_label(root: &Path, data_dir: &Path) -> String {
    data_dir
        .strip_prefix(root)
        .ok()
        .and_then(|rel| rel.components().next())
        .map_or_else(|| data_dir.display().to_string(), |c| c.as_os_str().to_string_lossy().into_owned())
}

/// ProPresenter libraries: v7 keeps one folder per library under
/// `Documents/ProPresenter/Libraries`, v6 uses `Documents/ProPresenter6`.
fn propresenter_libraries() -> Vec<(String, PathBuf)> {
    let Some(docs) = dirs::document_dir() else { return Vec::new() };
    let mut out = Vec::new();
    if let Ok(entries) = std::fs::read_dir(docs.join("ProPresenter").join("Libraries")) {
        let mut libs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
        libs.sort();
        for lib in libs {
            let name = lib.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            out.push((format!("ProPresenter 7 · {name}"), lib));
        }
    }
    let pro6 = docs.join("ProPresenter6");
    if pro6.is_dir() {
        out.push(("ProPresenter 6".to_string(), pro6));
    }
    out
}

fn detect() -> Vec<DetectedSource> {
    let mut found = Vec::new();
    for root in openlp_roots() {
        let Some(data) = openlp_data_dir(&root) else { continue };
        let contents = openlp_contents(&data);
        if !contents.is_empty() {
            found.push(DetectedSource {
                kind: "openlp",
                path: root.display().to_string(),
                label: "OpenLP".into(),
                contents,
            });
        }
    }
    for root in easyworship_roots() {
        for dir in easyworship::find_data_dirs(&root, 4) {
            let songs = count_rows(&dir.join("Songs.db"), "song");
            found.push(DetectedSource {
                kind: "easyworship",
                label: format!("EasyWorship · {}", ew_label(&root, &dir)),
                path: dir.display().to_string(),
                contents: vec![plural(songs, "song", "songs")],
            });
        }
    }
    for (label, dir) in propresenter_libraries() {
        let docs = files_with_ext(&dir, propresenter::DOCUMENT_EXTENSIONS).len();
        if docs > 0 {
            found.push(DetectedSource {
                kind: "propresenter",
                label,
                path: dir.display().to_string(),
                contents: vec![plural(docs, "presentation", "presentations")],
            });
        }
    }
    found
}

#[tauri::command]
pub async fn detect_import_sources() -> Result<Vec<DetectedSource>, String> {
    tauri::async_runtime::spawn_blocking(detect).await.map_err(|e| e.to_string())
}

// ------------------------------------------------------------ classifying

/// Everything found in the chosen paths: content for the session DB plus
/// Bible files for the Bible store.
#[derive(Default)]
struct Plan {
    content: ParsedSource,
    bibles: Vec<PathBuf>,
}

impl Plan {
    fn add(&mut self, result: Result<ParsedSource, String>, path: &Path) {
        match result {
            Ok(mut parsed) => {
                scope_song_ids(&mut parsed, path);
                self.content.merge(parsed);
            },
            Err(e) => self.content.report.fail(display_name(path), e),
        }
    }
}

/// Source-local numeric ids are not identities across different libraries.
/// Canonical paths keep re-imports stable and separate independent files.
fn scope_song_ids(parsed: &mut ParsedSource, path: &Path) {
    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let namespace = format!("{:x}", Sha256::digest(canonical.as_os_str().as_encoded_bytes()));
    let scope = |song: &mut rhema_notes::import::ImportedSong| {
        song.id = format!("import-{namespace}-{}", song.id);
    };
    for song in &mut parsed.songs { scope(song); }
    for (source, deck) in &mut parsed.decks {
        deck.origin = Some(format!("{namespace}:decks:{source}"));
    }
    for (index, service) in parsed.services.iter_mut().enumerate() {
        service.origin = Some(format!("{namespace}:service:{index}"));
        for (item_index, item) in service.items.iter_mut().enumerate() {
            if let rhema_notes::import::ServiceItem::Song(song) = item {
                scope(song);
                song.id = format!("{}:service:{index}:item:{item_index}", song.id);
            }
        }
    }
}

fn display_name(path: &Path) -> String {
    path.file_name().map_or_else(|| path.display().to_string(), |n| n.to_string_lossy().into_owned())
}

fn ext(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase()
}

fn classify_openlp_data(data: &Path, plan: &mut Plan) {
    let songs = data.join("songs/songs.sqlite");
    if songs.is_file() {
        plan.add(openlp::read_db(&songs), &songs);
    }
    let custom = data.join("custom/custom.sqlite");
    if custom.is_file() {
        plan.add(openlp_service::read_custom_db(&custom), &custom);
    }
    plan.bibles.extend(files_with_ext(&data.join("bibles"), &["sqlite"]));
}

fn classify_sqlite(path: &Path, plan: &mut Plan) {
    let tables = sqlite_tables(path);
    let has = |t: &str| tables.contains(t);
    if has("songs") && has("authors") {
        plan.add(openlp::read_db(path), path);
    } else if has("custom_slide") {
        plan.add(openlp_service::read_custom_db(path), path);
    } else if has("verse") && has("book") && has("metadata") {
        plan.bibles.push(path.to_path_buf());
    } else if has("song") {
        let dir = path.parent().unwrap_or(path);
        plan.add(easyworship::read_data_dir(dir), &dir.join("Songs.db"));
    } else {
        plan.content.report.fail(display_name(path), "not a song, custom slide or Bible database");
    }
}

fn classify_file(path: &Path, plan: &mut Plan) {
    match ext(path).as_str() {
        "sqlite" | "db" => classify_sqlite(path, plan),
        e if propresenter::DOCUMENT_EXTENSIONS.contains(&e) => {
            plan.add(Ok(propresenter::read_documents(&[path.to_path_buf()])), path);
        }
        e if propresenter::PLAYLIST_EXTENSIONS.contains(&e) => plan.add(propresenter::read_playlist(path), path),
        e if openlp_service::SERVICE_EXTENSIONS.contains(&e) => plan.add(openlp_service::read_service(path), path),
        easyworship::SCHEDULE_EXTENSION => plan.add(easyworship::read_schedule(path), path),
        e if ccli::EXTENSIONS.contains(&e) => plan.add(Ok(ccli::read_files(&[path])), path),
        "xml" | "osis" | "zefania" | "zef" => plan.bibles.push(path.to_path_buf()),
        _ => plan.content.report.fail(display_name(path), "file type not supported"),
    }
}

fn classify_dir(dir: &Path, plan: &mut Plan, depth: usize) {
    if let Some(data) = openlp_data_dir(dir) {
        classify_openlp_data(&data, plan);
        return;
    }
    let ew = easyworship::find_data_dirs(dir, 5);
    match ew.as_slice() {
        [] => {}
        [one] => {
            plan.add(easyworship::read_data_dir(one), &one.join("Songs.db"));
            return;
        }
        many => {
            plan.content.report.fail(
                display_name(dir),
                format!(
                    "contains {} EasyWorship profiles; choose one profile folder: {}",
                    many.len(),
                    many.iter().map(|d| ew_label(dir, d)).collect::<Vec<_>>().join(", ")
                ),
            );
            return;
        }
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        plan.content.report.fail(display_name(dir), "folder could not be read");
        return;
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    let documents: Vec<PathBuf> = paths.iter().filter(|p| propresenter::is_document(p)).cloned().collect();
    for document in &documents {
        classify_file(document, plan);
    }
    for path in paths.iter().filter(|p| !propresenter::is_document(p)) {
        if path.is_dir() {
            if depth > 0 {
                classify_dir(path, plan, depth - 1);
            }
        } else if supported_extension(path) {
            classify_file(path, plan);
        }
    }
}

/// Inside folders, only look at files that can be imported (a folder of
/// mixed documents should not report every PDF as a failure).
fn supported_extension(path: &Path) -> bool {
    let e = ext(path);
    propresenter::PLAYLIST_EXTENSIONS.contains(&e.as_str())
        || openlp_service::SERVICE_EXTENSIONS.contains(&e.as_str())
        || e == easyworship::SCHEDULE_EXTENSION
        || ccli::EXTENSIONS.contains(&e.as_str())
        || matches!(e.as_str(), "xml" | "sqlite" | "db" | "osis" | "zefania" | "zef")
}

fn classify(paths: &[String]) -> Result<Plan, String> {
    if paths.is_empty() {
        return Err("No file or folder chosen".into());
    }
    let mut plan = Plan::default();
    for raw in paths {
        let path = PathBuf::from(raw);
        if path.is_dir() {
            classify_dir(&path, &mut plan, 2);
        } else if path.is_file() {
            classify_file(&path, &mut plan);
        } else {
            plan.content.report.fail(display_name(&path), "not found");
        }
    }
    Ok(plan)
}

// ---------------------------------------------------------------- import

// Runs on a blocking worker. Drop the DB lock before rebuilding detection.
pub(super) fn import_songs_and_refresh(
    db: &DbState,
    runtime: &super::song_detection::SongDetectionRuntime,
    content: ParsedSource,
    overwrite: bool,
) -> Result<ImportReport, String> {
    let report = if content.is_empty() { content.report } else {
        db.lock().map_err(|e| e.to_string())?.import_content(content, overwrite).map_err(|e| e.to_string())?
    };
    if report.imported + report.updated > 0 {
        super::song_detection::refresh_lyrics(runtime, db)?;
    }
    Ok(report)
}

// Serialize import + index installation so concurrent imports cannot install
// an older snapshot last. Build outside AppState's lock to keep detection usable.
fn import_bibles_and_refresh(
    app: &Mutex<AppState>,
    parsed: Vec<(String, Result<rhema_bible::ParsedBible, rhema_bible::BibleError>)>,
    overwrite: bool,
) -> Result<(Vec<rhema_bible::BibleImportReport>, Vec<rhema_notes::import::ImportFailure>), String> {
    static IMPORT_LOCK: Mutex<()> = Mutex::new(());
    let _serial = IMPORT_LOCK.lock().map_err(|e| e.to_string())?;
    if parsed.is_empty() { return Ok((Vec::new(), Vec::new())); }
    let store = {
        let state = app.lock().map_err(|e| e.to_string())?;
        state.bible_db.as_ref().ok_or("Bible database not loaded")?
            .user_store().ok_or("Imported Bibles are not available in this session")?
    };
    let mut bibles = Vec::new();
    let mut failures = Vec::new();
    for (name, parsed) in parsed {
        match parsed.and_then(|b| store.import_bible(&b, overwrite)) {
            Ok(report) => bibles.push(report),
            Err(e) => failures.push(rhema_notes::import::ImportFailure { item: name, reason: e.to_string() }),
        }
    }
    if bibles.iter().any(|b| matches!(b.status, rhema_bible::BibleImportStatus::Imported | rhema_bible::BibleImportStatus::Updated)) {
        let verses = {
            let state = app.lock().map_err(|e| e.to_string())?;
            state.bible_db.as_ref().ok_or("Bible database not loaded")?
                .load_all_verses_for_quotation(Some("en"))
        };
        match verses {
            Ok(verses) => {
                let matcher = rhema_detection::QuotationMatcher::build(verses);
                app.lock().map_err(|e| e.to_string())?.quotation_matcher = matcher;
            }
            Err(e) => failures.push(rhema_notes::import::ImportFailure {
                item: "Bible detection index".into(), reason: format!("Restart Manna to rebuild quotation detection: {e}"),
            }),
        }
    }
    Ok((bibles, failures))
}

#[tauri::command]
pub async fn import_content(
    handle: tauri::AppHandle,
    paths: Vec<String>,
    overwrite: bool,
) -> Result<ContentImportResult, String> {
    let plan = tauri::async_runtime::spawn_blocking(move || classify(&paths)).await.map_err(|e| e.to_string())??;
    let Plan { content, bibles: bible_files } = plan;

    let worker = handle.clone();
    let mut report = tauri::async_runtime::spawn_blocking(move || {
        import_songs_and_refresh(&worker.state::<DbState>(), &worker.state::<super::song_detection::SongDetectionRuntime>(), content, overwrite)
    }).await.map_err(|e| e.to_string())??;

    let parsed_bibles = tauri::async_runtime::spawn_blocking(move || {
        bible_files.into_iter().map(|p| (display_name(&p), rhema_bible::parse_bible_file(&p))).collect::<Vec<_>>()
    })
    .await
    .map_err(|e| e.to_string())?;

    let worker = handle.clone();
    let (bibles, failures) = tauri::async_runtime::spawn_blocking(move || {
        import_bibles_and_refresh(&worker.state::<Mutex<AppState>>(), parsed_bibles, overwrite)
    }).await.map_err(|e| e.to_string())??;
    report.failed.extend(failures);

    Ok(ContentImportResult { report, bibles })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bible_import_and_replacement_refresh_quotation_detection_without_restart() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("bundle.db");
        let conn = Connection::open(&bundle).unwrap();
        conn.execute_batch(include_str!("../../../data/schema.sql")).unwrap();
        drop(conn);
        let mut state = AppState::new();
        state.bible_db = Some(rhema_bible::BibleDb::open_with_user(&bundle, &dir.path().join("user.db")).unwrap());
        let app = Mutex::new(state);
        let original = "Bright stars shine above the quiet evening valley";
        let replacement = "Gentle rivers flow through the green mountain forest";
        let parsed = |text| vec![("test.xml".into(), rhema_bible::import::parse_osis(
            &format!(r#"<osis><osisText osisIDWork="TEST" xml:lang="en"><div type="book" osisID="Gen"><verse osisID="Gen.1.1">{text}</verse></div></osisText></osis>"#), "test"))];
        let (reports, errors) = import_bibles_and_refresh(&app, parsed(original), false).unwrap();
        assert!(errors.is_empty());
        assert_eq!(reports[0].status, rhema_bible::BibleImportStatus::Imported);
        let first = app.lock().unwrap().quotation_matcher.match_transcript(original);
        assert!(!first.is_empty());
        let (reports, errors) = import_bibles_and_refresh(&app, parsed(replacement), false).unwrap();
        assert!(errors.is_empty());
        assert_eq!(reports[0].status, rhema_bible::BibleImportStatus::SkippedExisting);
        assert!(!app.lock().unwrap().quotation_matcher.match_transcript(original).is_empty());
        let (_, errors) = import_bibles_and_refresh(&app, parsed(replacement), true).unwrap();
        assert!(errors.is_empty());
        let state = app.lock().unwrap();
        assert!(state.quotation_matcher.match_transcript(original).is_empty());
        let hits = state.quotation_matcher.match_transcript(replacement);
        assert!(!hits.is_empty());
        assert_ne!(hits[0].verse_id, first[0].verse_id);
    }

    #[test]
    fn custom_deck_sources_keep_separate_template_identities() {
        let dir = tempfile::tempdir().unwrap();
        let make = |name: &str| {
            let path = dir.path().join(name);
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch("CREATE TABLE custom_slide (title TEXT, text TEXT); INSERT INTO custom_slide VALUES ('Welcome', '<song><lyrics><verse type=\"custom\" label=\"1\">Hello</verse></lyrics></song>');").unwrap();
            path
        };
        let first = make("first.sqlite");
        let second = make("second.sqlite");
        let parsed = classify(&[first.display().to_string(), second.display().to_string()]).unwrap().content;
        assert_ne!(parsed.decks[0].1.origin, parsed.decks[1].1.origin);
        let db = SessionDb::open(std::path::Path::new(":memory:")).unwrap();
        db.import_content(parsed, true).unwrap();
        assert_eq!(db.list_templates().unwrap().len(), 2);
        db.import_content(classify(&[first.display().to_string()]).unwrap().content, true).unwrap();
        assert_eq!(db.list_templates().unwrap().len(), 2);
    }

    fn lyric_file(path: &Path, title: &str, line: &str) {
        std::fs::write(path, format!("{title}\n\nVerse 1\n{line}\n\nCCLI Song # 123\n")).unwrap();
    }

    #[test]
    fn different_libraries_with_the_same_song_id_never_replace_each_other() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first.txt");
        let second = dir.path().join("second.txt");
        lyric_file(&first, "First", "Bright stars shining in the evening sky");
        lyric_file(&second, "Second", "Gentle waves rolling on the golden sand");
        let parse = |p: &Path| classify(&[p.display().to_string()]).unwrap().content;
        let first_id = parse(&first).songs[0].id.clone();
        let second_id = parse(&second).songs[0].id.clone();
        assert_ne!(first_id, second_id);
        let db = SessionDb::open(&dir.path().join("manna.db")).unwrap();
        db.import_content(parse(&first), false).unwrap();
        let added = db.import_content(parse(&second), true).unwrap();
        assert_eq!((added.imported, added.updated), (1, 0));
        assert_eq!(db.get_song(&first_id).unwrap().3, "First");
        lyric_file(&second, "Second revised", "New lyrics from the same source");
        assert_eq!(db.import_content(parse(&second), false).unwrap().skipped_existing, 1);
        assert_eq!(db.get_song(&second_id).unwrap().3, "Second");
        assert_eq!(db.import_content(parse(&second), true).unwrap().updated, 1);
        assert_eq!(db.get_song(&second_id).unwrap().3, "Second revised");
        assert_eq!(db.get_song(&first_id).unwrap().3, "First");
    }

    #[test]
    fn easyworship_folder_and_database_selection_share_identity() {
        let dir = tempfile::tempdir().unwrap();
        let songs = dir.path().join("Songs.db");
        Connection::open(&songs).unwrap().execute_batch("CREATE TABLE song (title TEXT, author TEXT); INSERT INTO song VALUES ('Song', 'Author');").unwrap();
        Connection::open(dir.path().join("SongWords.db")).unwrap().execute_batch("CREATE TABLE word (song_id INTEGER, words TEXT); INSERT INTO word VALUES (1, 'Words of the imported song');").unwrap();
        let folder = classify(&[dir.path().display().to_string()]).unwrap();
        let file = classify(&[songs.display().to_string()]).unwrap();
        assert_eq!(folder.content.songs.len(), 1);
        assert_eq!(folder.content.songs[0].id, file.content.songs[0].id);
    }

    #[test]
    fn folder_import_includes_songselect_text_and_bible_xml() {
        let dir = tempfile::tempdir().unwrap();
        lyric_file(&dir.path().join("song.txt"), "New song", "Bright stars shining in the evening sky");
        std::fs::write(dir.path().join("bible.xml"), "<bible/>").unwrap();
        std::fs::write(dir.path().join("notes.pdf"), "%PDF").unwrap();
        let nested = dir.path().join("songs");
        std::fs::create_dir(&nested).unwrap();
        lyric_file(&nested.join("nested.txt"), "Nested", "New words in a nested folder");
        let plan = classify(&[dir.path().display().to_string()]).unwrap();
        assert_eq!(plan.content.songs.len(), 2);
        assert_eq!(plan.bibles, [dir.path().join("bible.xml")]);
        assert!(plan.content.report.failed.is_empty());
    }

    #[test]
    fn ew_label_is_profile_folder() {
        let root = Path::new("/docs/EasyWorship");
        assert_eq!(ew_label(root, Path::new("/docs/EasyWorship/Sunday/v6.1/Databases/Data")), "Sunday");
    }

    #[test]
    fn unknown_and_missing_paths_are_reported_not_fatal() {
        assert!(classify(&[]).is_err());
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("notes.pdf");
        std::fs::write(&pdf, b"%PDF").unwrap();
        let plan = classify(&[pdf.display().to_string(), "/no/such/file.pro".into()]).unwrap();
        assert_eq!(plan.content.report.failed.len(), 2);
    }

    #[test]
    fn openlp_folder_collects_songs_custom_and_bibles() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("openlp").join("Data");
        for sub in ["songs", "custom", "bibles"] {
            std::fs::create_dir_all(data.join(sub)).unwrap();
        }
        Connection::open(data.join("custom/custom.sqlite"))
            .unwrap()
            .execute_batch(
                "CREATE TABLE custom_slide (id INTEGER PRIMARY KEY, title TEXT, text TEXT);
                 INSERT INTO custom_slide (title, text) VALUES ('Hi', '<song><lyrics><verse type=\"custom\" label=\"1\"><![CDATA[Hello]]></verse></lyrics></song>');",
            )
            .unwrap();
        std::fs::write(data.join("bibles/KJV.sqlite"), b"").unwrap();
        let plan = classify(&[dir.path().join("openlp").display().to_string()]).unwrap();
        assert_eq!(plan.content.decks.len(), 1);
        assert_eq!(plan.bibles.len(), 1);
    }
}
