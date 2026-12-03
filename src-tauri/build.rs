fn main() {
    if matches!(std::env::var("CARGO_CFG_TARGET_OS").as_deref(), Ok("macos" | "ios")) {
        println!("cargo:rustc-link-lib=framework=LocalAuthentication");
        println!("cargo:rustc-link-lib=framework=Foundation");
        if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
            println!("cargo:rustc-link-lib=framework=UserNotifications");
            println!("cargo:rustc-link-lib=framework=AVFoundation");
            println!("cargo:rustc-link-lib=framework=MediaPlayer");
            println!("cargo:rustc-link-lib=framework=Network");
            println!("cargo:rustc-link-lib=framework=UIKit");
            println!("cargo:rustc-link-lib=framework=BackgroundTasks");
            println!("cargo:rerun-if-changed=src/background_prefetch.m");
            cc::Build::new().file("src/background_prefetch.m").flag("-fobjc-arc").flag("-fblocks").compile("teledrive_background_prefetch");
            println!("cargo:rerun-if-changed=src/network_status.m");
            cc::Build::new().file("src/network_status.m").flag("-fobjc-arc").flag("-fblocks").compile("teledrive_network_status");
            println!("cargo:rerun-if-changed=src/background_audio.m");
            cc::Build::new().file("src/background_audio.m").flag("-fobjc-arc").flag("-fblocks").compile("teledrive_background_audio");
        }
        println!("cargo:rerun-if-changed=src/biometrics_macos.m");
        cc::Build::new()
            .file("src/biometrics_macos.m")
            .flag("-Wno-unused-parameter")
            .compile("teledrive_biometrics_macos");
    }
    tauri_build::build();
}
