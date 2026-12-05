use std::process::Command;
#[test]
fn label_changes_preserve_history_and_explicit_resets_clear_it() {
    let fixture =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/lyrics-replay.json");
    let output = Command::new("cargo")
        .args(["run", "--offline", "--quiet", "--manifest-path"])
        .arg(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"))
        .args(["--example", "lyrics_replay", "--"])
        .arg(fixture)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let text = String::from_utf8(output.stdout).unwrap();
    let rows: Vec<_> = text.lines().collect();
    assert!(
        rows[1].contains("retained_words=14"),
        "label must not clear the 7 previous words: {text}"
    );
    assert!(
        rows[2].contains("retained_words=7"),
        "explicit recording reset must clear history: {text}"
    );
    assert!(
        rows[3].contains("expected= correct=true"),
        "unrelated words must not match: {text}"
    );
}
