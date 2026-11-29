# App-owned Bible and detection resources

Normal startup uses `<app_data_dir>/resources/packs/<manifest hash>/`. `resources/current.json` records the expected SHA-256 of every resource. The store includes the Bible database, embedding models and tokenizers, verse indexes and optional offline speech models.

- First startup copies the available resource set into the app data folder. Copies are independent regular files, even if the installation inputs were symbolic links.
- Startup verifies each expected hash. Missing/damaged files are repaired only from a matching installation source. Files that cannot be repaired are excluded from runtime resolution and reported to the operator.
- A packaged `standard-package.json` selects its exact resource set, so an update cannot accidentally load an older database/model combination. Old packs remain intact for running processes.
- Development can reopen an existing verified set even after the source checkout has disappeared. Checkout files remain build/import inputs, not runtime dependencies after migration.
- Bible startup queries translations, books and verses before marking the database ready. Quotation and semantic readiness come from actual initialized detectors; failed semantic warm-up tries the next model.
- Healthy startup is silent. Failed checks produce a dismissible notification; the full file errors are written to the app log.
- `--verify-package` deliberately bypasses the app-data store and checks resources from the actual installed bundle. No network download is part of resource installation or validation.

## Validation (29 November 2026)

The local migration copied and verified 30 files (1,666,504,161 bytes). The independent database passed SQLite integrity checking and contains 10 translations / 311,074 verses, including KJV John 3:16. The originals were retained as build inputs; the migration did not launch or restart the app.

After the user requested a restart, the app was launched at 12:27. Its logs confirmed that the Bible database and MiniLM model loaded from the app-data pack, NIV/NLT indexes loaded, semantic warm-up completed, and `bible_ready=true semantic_ready=true`.

The resource-store tests cover source removal, regular-file copies of symlinks, hash failures, repair, changed installation inputs, package upgrades, path traversal and parent symlink rejection. Native startup tests cover missing, empty and copied WAL-mode databases. Frontend tests cover healthy startup, persistent failure notices and unavailable health commands.

131 native tests passed; 6 existing opt-in tests were ignored. 589 frontend tests passed. Frontend type checking, ESLint and production build passed. Strict Clippy encounters existing warnings in unchanged crates; the app-only Clippy check also reports existing warnings. No installer was rebuilt or republished as part of this change.
