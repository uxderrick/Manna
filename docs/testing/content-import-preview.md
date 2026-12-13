# PR #2 import integration validation

Base: master `179d22be8498ba7bdb1ae2d51fe6fdc5f1bdb591`.
Original import head: `433f4c3d5c2008fb7320bc81260a32afca8d1908`.

The changes were validated in the isolated `codex/pr2-import-preview` worktree before being committed for PR #2.

## Repairs

- Keep master’s background song search, sound detection, and checked app-owned Bible startup.
- Namespace imported song IDs by canonical source-file path. A numeric ID from another library cannot overwrite an existing song. EasyWorship folder and Songs.db selections use the same identity.
- Rebuild active lyrics detection after import and replacement on a blocking worker, after releasing the database lock. Imports while Songs mode is off invalidate the cached index. Importing does not emit detections or renew match/history timers.
- Preserve OpenLP’s explicit order, repeated sections, and omitted sections. Store the full arrangement as stanzas with automatic chorus disabled.
- Include supported text, binary, XML and database files in folder scans. A generic songs subfolder is not mistaken for an OpenLP library.
- Keep a corrupt imported-Bible store from disabling the bundled Bibles.
- Track imported templates by source identity in a separate mapping table. Same-named manual templates and other libraries are preserved. Replacement retains the template ID and operator name.
- Keep embedded service songs separate from same-titled library songs, and apply keep/replace to their lyrics. OpenLP service exports preserve repeated choruses too.
- Rebuild Bible quotation detection after import/replacement on a blocking worker. Serialize refreshes and build the index outside the application-state lock. Clear frontend context-search caches and reject stale in-flight index loads.

## Verification on 5 December 2026

- Full frontend suite after final review fixes: 706 passed across 131 files.
- Full native workspace suite with default Whisper/ONNX features: 642 passed, 14 ignored, zero failures.
- Production frontend build, final TypeScript check and ESLint passed.
- Workspace Clippy completed successfully; existing project warnings remain. No warnings reported in the repaired import command or startup helper.
- Before the final review fixes, the native preview was built and started with its own identifier and data. Startup logged `bible_ready=true`, `semantic_ready=true`, and 217696 verses loaded for quotation matching. Frontend and broadcast assets returned HTTP 200.
- `git diff --check HEAD` passed; no unresolved index entries.

The new source-order test failed on the original importer (repeated choruses lost and an unused verse retained), then passed after the repair. Other new tests cover conflicting source IDs, keep/replace re-imports, file/folder identity, nested folders, detection after insert/replacement/mode changes, Bible reopen/fallback, and Go Live at an imported stanza.

New final-review tests cover template collisions and deletion/re-import, separate custom-slide sources, embedded song identity and replacement, live lyrics-index refresh for service songs, Bible quotation replacement, and an in-flight context-search race.

Existing song history, previous-song expiry, transcript replay, queue navigation, microphone forwarding, sound policy, fingerprint, and scripture tests remain passing. The replay test retains its existing reduced-empty-time expectations.

## Limits

- The preview was rebuilt and restarted with the final review fixes. Startup confirmed Bible and semantic resources ready. A manual test detected Amazing Grace through lyrics and loaded both sound models; it did not verify recognition by sound or exercise imports. History and scrolling passed automated tests but are not directly logged.
- This is macOS validation. Windows CI has not been run on these uncommitted changes.
- The ignored native tests require external models, recordings, credentials or reference exports. No new live microphone or acoustic song-recognition accuracy claim is made.
- CLEWS and YAMNet model files are installed in the isolated preview data, not committed to the repository.
- Source identity follows the canonical file path. Moving an export or choosing a different backup path creates a separate import. Legacy script IDs are preserved rather than guessed to belong to that source. This prefers duplicates over overwriting unrelated songs.
- Existing format limits remain: external service media are placeholders; Bible service slides are text announcements. Real EasyWorship/ProPresenter exports still need validation beyond fixtures.

## Repeat checks

```sh
bun run test:run --maxWorkers=4
bun run build
bun run lint
cargo test --manifest-path src-tauri/Cargo.toml --workspace --locked
cargo clippy --manifest-path src-tauri/Cargo.toml --workspace --all-targets --locked
```
