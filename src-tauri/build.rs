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
        println!("cargo:rerun-if-changed=src/browser_tab_sync.h");
        println!("cargo:rerun-if-changed=src/browser_secure_proxy.h");
        println!("cargo:rerun-if-changed=src/browser_tls_first_flight.h");
        println!("cargo:rerun-if-changed=src/browser_gm_runtime.mjs");
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR"));
        let js = std::fs::read_to_string("src/browser_gm_runtime.mjs").expect("browser GM runtime");
        let js = js.replacen("export function createBrowserRuntime", "function createBrowserRuntime", 1);
        let escaped = js.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n").replace('\r', "\\r");
        std::fs::write(out.join("browser_gm_generated.h"), format!("#define TD_BROWSER_GM_RUNTIME @\"{}\"\n", escaped)).expect("generate browser runtime header");
        for (source, library) in [
            ("src/background_prefetch.m", "teledrive_background_prefetch"),
            ("src/network_status.m", "teledrive_network_status"),
            ("src/background_audio.m", "teledrive_background_audio"),
            ("src/biometrics_ios.m", "teledrive_biometrics_ios"),
            ("src/ios_backup.m", "teledrive_ios_backup"),
            ("src/smart_ocr.m", "teledrive_smart_ocr"),
            ("src/private_browser.m", "teledrive_private_browser"),
            ("src/browser_archive.m", "teledrive_browser_archive"),
            ("src/browser_tab_sync.m", "teledrive_browser_tab_sync"),
            ("src/browser_secure_proxy.m", "teledrive_browser_secure_proxy"),
        ] {
            println!("cargo:rerun-if-changed={source}");
            cc::Build::new()
                .file(source)
                .include(&out)
                .flag("-fobjc-arc")
                .flag("-fblocks")
                .compile(library);
        }
    }
    tauri_build::build();
}
