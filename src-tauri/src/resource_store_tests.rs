use super::*;
use std::fs;

fn source(root: &Path) -> PathBuf {
    let path = root.join("checkout");
    fs::create_dir_all(path.join("data")).unwrap();
    fs::create_dir_all(path.join("models/fallback-minilm")).unwrap();
    fs::write(path.join("data/rhema.db"), b"bible").unwrap();
    fs::write(path.join("models/fallback-minilm/model.onnx"), b"model").unwrap();
    path
}

#[test]
fn copies_are_independent_after_the_original_folder_is_removed() {
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    let data = temp.path().join("app-data");
    let store = ResourceStore::prepare(&data, Some(&original)).unwrap();
    fs::remove_dir_all(original).unwrap();
    let reopened = ResourceStore::prepare(&data, None).unwrap();
    assert_eq!(
        fs::read(reopened.root.join("data/rhema.db")).unwrap(),
        b"bible"
    );
    assert_eq!(store.root, reopened.root);
    assert!(reopened.issues.is_empty());
}

#[test]
fn detects_a_damaged_managed_file_without_a_source() {
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    let data = temp.path().join("app-data");
    let store = ResourceStore::prepare(&data, Some(&original)).unwrap();
    fs::write(store.root.join("data/rhema.db"), b"wrong").unwrap();
    let reopened = ResourceStore::prepare(&data, None).unwrap();
    assert_eq!(reopened.issues.len(), 1);
    assert!(reopened.issues[0].contains("data/rhema.db"));
}

#[test]
fn repairs_a_missing_or_damaged_file_from_the_matching_source() {
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    let data = temp.path().join("app-data");
    let store = ResourceStore::prepare(&data, Some(&original)).unwrap();
    fs::remove_file(store.root.join("data/rhema.db")).unwrap();
    fs::write(
        store.root.join("models/fallback-minilm/model.onnx"),
        b"damaged",
    )
    .unwrap();
    let repaired = ResourceStore::prepare(&data, Some(&original)).unwrap();
    assert!(repaired.issues.is_empty());
    assert_eq!(
        fs::read(repaired.root.join("data/rhema.db")).unwrap(),
        b"bible"
    );
    assert_eq!(
        fs::read(repaired.root.join("models/fallback-minilm/model.onnx")).unwrap(),
        b"model"
    );
}

#[test]
fn ignores_unrelated_files_and_download_caches() {
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    fs::write(original.join("data/private.json"), "private").unwrap();
    fs::create_dir_all(original.join("models/.cache")).unwrap();
    fs::write(original.join("models/.cache/secret.json"), "private").unwrap();
    let store = ResourceStore::prepare(&temp.path().join("app-data"), Some(&original)).unwrap();
    assert!(!store.root.join("data/private.json").exists());
    assert!(!store.root.join("models/.cache/secret.json").exists());
}

#[test]
fn refuses_path_traversal_in_a_package_manifest() {
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    fs::write(
        original.join("standard-package.json"),
        r#"{"version":1,"files":{"../outside":"abc"}}"#,
    )
    .unwrap();
    assert!(ResourceStore::prepare(&temp.path().join("app-data"), Some(&original)).is_err());
}

#[test]
fn does_not_trust_a_package_file_with_the_wrong_hash() {
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    fs::write(
        original.join("standard-package.json"),
        format!(
            r#"{{"version":1,"files":{{"data/rhema.db":"{}"}}}}"#,
            "0".repeat(64)
        ),
    )
    .unwrap();
    let store = ResourceStore::prepare(&temp.path().join("app-data"), Some(&original)).unwrap();
    assert!(!store.issues.is_empty());
    assert!(!store.root.join("data/rhema.db").exists());
}

#[test]
fn a_new_package_selects_a_new_set_without_overwriting_the_old_set() {
    use sha2::{Digest, Sha256};
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    let data = temp.path().join("app-data");
    let old = ResourceStore::prepare(&data, Some(&original)).unwrap();
    fs::write(original.join("data/rhema.db"), b"updated bible").unwrap();
    let hash = format!("{:x}", Sha256::digest(b"updated bible"));
    fs::write(
        original.join("standard-package.json"),
        format!(r#"{{"version":1,"files":{{"data/rhema.db":"{hash}"}}}}"#),
    )
    .unwrap();
    let new = ResourceStore::prepare(&data, Some(&original)).unwrap();
    assert_ne!(old.root, new.root);
    assert_eq!(fs::read(old.root.join("data/rhema.db")).unwrap(), b"bible");
    assert_eq!(
        fs::read(new.root.join("data/rhema.db")).unwrap(),
        b"updated bible"
    );
}

#[test]
fn unavailable_sources_do_not_create_an_empty_bible_database() {
    let temp = tempfile::tempdir().unwrap();
    assert!(ResourceStore::prepare(temp.path(), None).is_err());
    assert!(!temp.path().join("resources/data/rhema.db").exists());
}

#[cfg(unix)]
#[test]
fn copied_symlinks_become_independent_regular_files() {
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    fs::write(temp.path().join("original.db"), b"original").unwrap();
    fs::remove_file(original.join("data/rhema.db")).unwrap();
    std::os::unix::fs::symlink(
        temp.path().join("original.db"),
        original.join("data/rhema.db"),
    )
    .unwrap();
    let store = ResourceStore::prepare(&temp.path().join("app-data"), Some(&original)).unwrap();
    assert!(!store.root.join("data/rhema.db").is_symlink());
    fs::remove_file(temp.path().join("original.db")).unwrap();
    assert_eq!(
        fs::read(store.root.join("data/rhema.db")).unwrap(),
        b"original"
    );
}

#[test]
fn damaged_files_are_not_returned_as_runtime_paths() {
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    let data = temp.path().join("app-data");
    let store = ResourceStore::prepare(&data, Some(&original)).unwrap();
    fs::write(store.path("data/rhema.db"), b"damaged").unwrap();
    let reopened = ResourceStore::prepare(&data, None).unwrap();
    assert!(!reopened.path("data/rhema.db").exists());
}

#[test]
fn changed_sources_do_not_replace_a_verified_local_bible() {
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    let data = temp.path().join("app-data");
    let store = ResourceStore::prepare(&data, Some(&original)).unwrap();
    fs::write(original.join("data/rhema.db"), b"unrelated data").unwrap();
    let reopened = ResourceStore::prepare(&data, Some(&original)).unwrap();
    assert_eq!(fs::read(reopened.path("data/rhema.db")).unwrap(), b"bible");
    assert_eq!(store.root, reopened.root);
}

#[cfg(unix)]
#[test]
fn managed_parent_symlinks_cannot_redirect_resource_writes() {
    let temp = tempfile::tempdir().unwrap();
    let original = source(temp.path());
    let data = temp.path().join("app-data");
    let store = ResourceStore::prepare(&data, Some(&original)).unwrap();
    fs::remove_dir_all(store.root.join("data")).unwrap();
    let outside = temp.path().join("outside");
    fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, store.root.join("data")).unwrap();
    assert!(ResourceStore::prepare(&data, Some(&original)).is_err());
    assert!(!outside.join("rhema.db").exists());
}
