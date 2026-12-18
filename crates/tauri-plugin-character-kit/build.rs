use std::env;
use std::path::PathBuf;
use std::process::Command;

const COMMANDS: &[&str] = &[
    "secret_has",
    "secret_set",
    "secret_delete",
    "secret_clear_all",
    "secret_get",
    "approve_ready",
    "approve_answer",
    "cf_connect",
    "cf_disconnect",
    "cf_accounts",
    "cf_deploy",
    "cf_set_secrets",
    "cf_remove",
    "gh_device_start",
    "gh_device_poll",
    "gh_disconnect",
    "gh_orgs",
    "gh_create_repo",
    "oauth_loopback_start",
    "oauth_loopback_wait",
    "http_request",
    "fetch_public_https",
    "save_download",
    "state_load",
    "state_save",
    "iap_catalog",
    "iap_entitlements",
    "iap_purchase",
    "iap_restore",
    "character_desk_chat",
];

fn compile_storekit2_bridge() {
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if env::var_os("CARGO_FEATURE_STOREKIT2").is_none() || target_os != "macos" {
        return;
    }

    println!("cargo:rerun-if-changed=swift/StoreKitBridge.swift");
    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    let triple = match target_arch.as_str() {
        "aarch64" => "arm64-apple-macos12.0",
        "x86_64" => "x86_64-apple-macos12.0",
        other => panic!("Unsupported macOS architecture for storekit2 bridge: {other}"),
    };

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR must be set"));
    let obj_path = out_dir.join("storekit_bridge.o");
    let lib_path = out_dir.join("libstorekit_bridge.a");

    let swift_status = Command::new("xcrun")
        .args(["swiftc", "-parse-as-library", "-emit-object", "-O", "-target", triple, "-o"])
        .arg(&obj_path)
        .arg("swift/StoreKitBridge.swift")
        .status()
        .expect("failed to invoke xcrun swiftc for storekit2 bridge");
    assert!(swift_status.success(), "swiftc failed compiling StoreKitBridge.swift for {triple}");

    let ar_status = Command::new("ar")
        .args(["rcs"])
        .arg(&lib_path)
        .arg(&obj_path)
        .status()
        .expect("failed to invoke ar for storekit2 bridge");
    assert!(ar_status.success(), "ar failed archiving libstorekit_bridge.a");

    // Emit Swift runtime and compatibility library search paths matching swift-rs.
    let target_json = Command::new("xcrun")
        .args(["swiftc", "-print-target-info", "-target", triple])
        .output()
        .expect("failed to invoke xcrun swiftc -print-target-info");
    assert!(target_json.status.success(), "swiftc -print-target-info failed for {triple}");
    let info = String::from_utf8_lossy(&target_json.stdout);
    for line in info.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix('"')
            && let Some(path) = rest.strip_suffix("\",")
            && path.ends_with("/swift/macosx")
        {
            println!("cargo:rustc-link-search=native={path}");
        }
    }
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=storekit_bridge");
    println!("cargo:rustc-link-lib=framework=StoreKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
}

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
    compile_storekit2_bridge();
}
