# TeleDrive for iOS

[Tiếng Việt](#tiếng-việt) · [English](#english)

## Tiếng Việt

TeleDrive là trình quản lý tệp cho **iPhone và iPad chạy iOS/iPadOS 15 trở lên**. Ứng dụng dùng một kênh Telegram riêng tư của tài khoản đã đăng nhập để lưu tệp và chỉ mục. Giao diện hỗ trợ tiếng Việt và tiếng Anh.

### Tính năng

- Đăng nhập Telegram bằng số điện thoại hoặc mã QR, có hỗ trợ xác thực hai bước.
- Tổ chức tệp bằng thư mục, tìm kiếm, mục đánh dấu và thùng rác.
- Upload và download nhiều phần, xuất thư mục dưới dạng ZIP, xem trước tài liệu và phát media.
- Đồng bộ chỉ mục qua Telegram, lưu cache theo tài khoản và hỗ trợ khôi phục danh mục.
- Khóa ứng dụng bằng mã PIN hoặc xác thực thiết bị, mã hóa tệp tùy chọn và Private Vault.

Tệp thông thường nằm trong kênh Telegram. Bật chế độ mã hóa khi cần mã hóa tệp ở phía ứng dụng. Tải tệp và chạy tác vụ nền phụ thuộc vào kết nối, giới hạn của Telegram và thời gian chạy mà iOS cấp.

### Phát triển và build

Cần máy Mac có Xcode, Node.js 22, npm, Rust stable và XcodeGen. Với bản thiết bị thật, cài target Rust `aarch64-apple-ios`.

```sh
npm ci
rustup target add aarch64-apple-ios
mkdir -p src-tauri/gen/apple/{Externals,assets}
xcodegen generate --spec src-tauri/gen/apple/project.yml
npm test
npm run ios:dev
```

Nếu chạy trên iOS Simulator dùng Apple Silicon, cài thêm target `aarch64-apple-ios-sim`. Phiên bản trong repo là `0.1.0`.

### Đóng gói cho iPhone thật

```sh
npm run ios:esign
```

Chạy lệnh trên từ thư mục gốc trên macOS. Tauri khởi tạo build iOS và cung cấp cấu hình cho bước **Build Rust Code** của Xcode. Khi bước này báo thiếu `.tauri/cli-options-server.json`, hãy khởi động lại build bằng lệnh trên.

Gói nằm ở `release-dist/ios/TeleDrive-v0.1.0-ESign.zip`. ZIP chứa IPA arm64 chưa ký. Ký IPA bằng chứng chỉ và provisioning profile phù hợp trước khi cài lên thiết bị. GitHub Actions có workflow thủ công **Build unsigned iOS IPA**. Codemagic dùng workflow `ios-esign` trong [codemagic.yaml](codemagic.yaml).

### Mã nguồn

- `src/` chứa giao diện, Telegram, truyền tệp, đồng bộ, khôi phục và bản dịch.
- `src-tauri/` chứa mã Rust, các cầu nối native và project iOS tại `gen/apple/`.
- `scripts/build-ios-esign.sh` build, kiểm tra và đóng gói IPA arm64 cho thiết bị thật.

Xem thêm [kiến trúc](docs/ARCHITECTURE.md), [đóng góp](CONTRIBUTING.md) và [giấy phép GPL-3.0-or-later](LICENSE).

## English

TeleDrive is a file manager for **iPhone and iPad on iOS/iPadOS 15 or later**. It stores files and the drive index in a private Telegram channel owned by the signed-in account. The interface is available in Vietnamese and English.

### Features

- Telegram sign-in by phone number or QR code, with two-step verification support.
- Folders, search, starred items, and trash.
- Segmented uploads and downloads, folder export as ZIP, document previews, and media playback.
- Telegram index sync, account-scoped caches, and catalog recovery.
- App lock with a PIN or device authentication, optional file encryption, and a Private Vault.

Regular files are stored in the Telegram channel. Enable encryption when files need to be encrypted by the app. Transfers and background tasks depend on connectivity, Telegram limits, and the execution time granted by iOS.

### Develop and build

Use a Mac with Xcode, Node.js 22, npm, stable Rust, and XcodeGen. Install the `aarch64-apple-ios` Rust target for physical devices.

```sh
npm ci
rustup target add aarch64-apple-ios
mkdir -p src-tauri/gen/apple/{Externals,assets}
xcodegen generate --spec src-tauri/gen/apple/project.yml
npm test
npm run ios:dev
```

For an Apple Silicon iOS Simulator, also install `aarch64-apple-ios-sim`. The repository version is `0.1.0`.

### Package for a physical iPhone

```sh
npm run ios:esign
```

Run this command from the repository root on macOS. Tauri starts the iOS build and supplies configuration to the Xcode **Build Rust Code** phase. If that phase reports a missing `.tauri/cli-options-server.json`, restart the build with the command above.

The output is `release-dist/ios/TeleDrive-v0.1.0-ESign.zip`, which contains an unsigned arm64 IPA. Sign it with an appropriate certificate and provisioning profile before installing it on a device. GitHub Actions provides the manual **Build unsigned iOS IPA** workflow. Codemagic uses the `ios-esign` workflow in [codemagic.yaml](codemagic.yaml).

### Source layout

- `src/` contains the interface, Telegram integration, transfers, sync, recovery, and translations.
- `src-tauri/` contains Rust, native bridges, and the iOS project under `gen/apple/`.
- `scripts/build-ios-esign.sh` builds, validates, and packages the arm64 IPA for physical devices.

See the [architecture guide](docs/ARCHITECTURE.md), [contributing guide](CONTRIBUTING.md), and [GPL-3.0-or-later license](LICENSE).
