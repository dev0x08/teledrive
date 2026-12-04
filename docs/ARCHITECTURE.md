# TeleDrive iOS architecture

TeleDrive combines a React and TypeScript interface with a Tauri 2 WebView and a Rust native layer. The iOS target lives in [the Apple project](../src-tauri/gen/apple). The native Objective-C bridges handle LocalAuthentication, notifications, network state, audio, and background media tasks.

| Area | Implementation |
| --- | --- |
| Telegram transport | GramJS and the native socket bridge in [src/lib/telegram](../src/lib/telegram) and [proxy.rs](../src-tauri/src/proxy.rs) |
| Drive catalog | Serialized index writes, cloud discovery, and per-account local snapshots in [src/lib/storage](../src/lib/storage) |
| Transfers | Segment planning, upload checkpoints, chunked downloads, and atomic local writes in [src/lib/telegram](../src/lib/telegram) and [lib.rs](../src-tauri/src/lib.rs) |
| Recovery | Pending-index fingerprint validation, historical index scanning, and reconstruction of complete tagged uploads |
| Security | App lock, folder privacy, encryption, and Private Vault in [src/lib/secure](../src/lib/secure) |
| Media | Native audio, loopback streaming, and disk cache in [src-tauri/src](../src-tauri/src) |

The app uses the signed-in account's Telegram channel for documents and the drive index. Local manifests and caches record device state. iOS restricts directory walking to the app data directory. Background media tasks are subject to system limits.

See [README.md](../README.md#english) for the iOS toolchain and packaging process.
