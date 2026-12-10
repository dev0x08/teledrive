fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        for framework in [
            "Foundation", "Security", "LocalAuthentication", "UserNotifications", "AVFoundation",
            "MediaPlayer", "Network", "UIKit", "BackgroundTasks", "Photos", "UniformTypeIdentifiers", "Vision", "ImageIO", "CoreGraphics", "WebKit",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rustc-link-lib=z");
        println!("cargo:rerun-if-changed=src/browser_archive.h");
        for (source, library) in [
            ("src/background_prefetch.m", "teledrive_background_prefetch"),
            ("src/network_status.m", "teledrive_network_status"),
            ("src/background_audio.m", "teledrive_background_audio"),
            ("src/biometrics_ios.m", "teledrive_biometrics_ios"),
            ("src/ios_backup.m", "teledrive_ios_backup"),
            ("src/smart_ocr.m", "teledrive_smart_ocr"),
            ("src/private_browser.m", "teledrive_private_browser"),
            ("src/browser_archive.m", "teledrive_browser_archive"),
        ] {
            println!("cargo:rerun-if-changed={source}");
            cc::Build::new()
                .file(source)
                .flag("-fobjc-arc")
                .flag("-fblocks")
                .compile(library);
        }
    }
    tauri_build::build();
}
