use std::{env, path::PathBuf, process::Command};

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let source = "src/macos/Capture.swift";
    println!("cargo:rerun-if-changed={source}");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        _ => panic!("Unsupported macOS architecture"),
    };
    let path = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .expect("xcrun");
    assert!(path.status.success(), "Swift compiler missing");
    let swift = PathBuf::from(String::from_utf8(path.stdout).unwrap().trim());
    let libs = swift
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("lib/swift/macosx");
    let status = Command::new("xcrun")
        .args([
            "swiftc",
            "-swift-version",
            "6",
            "-parse-as-library",
            "-O",
            "-target",
            &format!("{arch}-apple-macosx11.0"),
            "-emit-library",
            "-static",
            source,
            "-o",
        ])
        .arg(out.join("libpicidae_capture.a"))
        .status()
        .expect("swiftc");
    assert!(status.success(), "ScreenCaptureKit bridge build failed");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-search=native={}", libs.display());
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-lib=static=picidae_capture");
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
}
