# TeleDrive Smart Drive / UI verification

Do not merge solely because GitHub reports a clean merge. Required gates: npm ci, npm run build, npm test, cargo check --target aarch64-apple-ios --lib --manifest-path src-tauri/Cargo.toml; build unsigned IPA with existing Codemagic workflow and validate on a physical iPhone.

## Regression checklist
- Login +84, OTP, 2FA, account switch, app PIN, Face ID fallback, privacy shield; no protected file names in quick search.
- Confirm cancel/OK on every delete dialog including history, trash, folders, offline copies and permanent deletion; shared-message versions must survive.
- Wi-Fi and cellular policy, channel and Saved Messages scan, incremental sync, pause/resume, quota and disk eviction; cached media remains offline-only on retry.
- Video/audio/photo preview, background current track, playlist repeat/shuffle, queue edits, locked/hidden transitions.
- Album, pins, tags, media history, encrypted same-account library export/import, Telegram snapshot publish/fetch, wrong password and cancellation.
- OCR, PDF/docx search, version restore, ZIP path/CRC and bounds, batch rename conflicts, logical storage metrics and security preferences.
- Layout on narrow iPhone and desktop, light/dark, Vietnamese/English, keyboard, safe area, landscape, modal scrolling and accessibility. Verify no FAB over non-Drive pages and no theme switch in search.

## Known boundaries
Snapshot sync is manual, not automatic conflict merge. Trash expiration requires explicit final confirmation. iOS can suspend background workers; no guarantee of indefinite sync or playlist auto-advance when suspended. ZIP extraction limits are intentional. CI and device test results must be recorded separately; source implementation alone is not a PASS.
