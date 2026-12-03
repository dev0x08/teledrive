fn main() {
    if matches!(std::env::var("CARGO_CFG_TARGET_OS").as_deref(), Ok("macos" | "ios")) {
        println!("cargo:rustc-link-lib=framework=LocalAuthentication");
        println!("cargo:rustc-link-lib=framework=Foundation");
        if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
            println!("cargo:rustc-link-lib=framework=UserNotifications");
        }
        println!("cargo:rerun-if-changed=src/biometrics_macos.m");
        cc::Build::new()
            .file("src/biometrics_macos.m")
            .flag("-Wno-unused-parameter")
            .compile("teledrive_biometrics_macos");
    }
    tauri_build::build();
}
