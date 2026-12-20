use serde_json::{Value, json};
use std::{env, process::Command};

const PLATFORM: &str = if cfg!(windows) {
    "win32"
} else if cfg!(target_os = "macos") {
    "macos"
} else {
    "x11"
};

fn run(args: &[&str]) -> (bool, Value) {
    let output = Command::new(env!("CARGO_BIN_EXE_picidae-native"))
        .args(args)
        .output()
        .unwrap();
    assert!(output.stderr.is_empty());
    (
        output.status.success(),
        serde_json::from_slice(&output.stdout).unwrap(),
    )
}

#[test]
fn capabilities_match_host() {
    let platform = PLATFORM;
    let (success, mut actual) = run(&["capabilities"]);
    if cfg!(target_os = "macos") {
        let object = actual.as_object_mut().unwrap();
        assert!(object.remove("accessibility").unwrap().is_boolean());
        assert_eq!(object.remove("semantic"), Some(json!(true)));
        let vision = object.remove("vision").unwrap();
        assert!(vision.is_boolean());
        assert_eq!(object.remove("screenCapture"), Some(vision));
        assert!(object.remove("screenCaptureKit").unwrap().is_boolean());
        assert_eq!(object.remove("pixelInput"), Some(json!(false)));
        assert_eq!(object.remove("captureBackend"), Some(json!("SCStream")));
    }
    assert_eq!(
        (success, actual),
        (
            true,
            json!({"os":env::consts::OS,"platforms":[platform],"overlay":cfg!(windows),"version":env!("CARGO_PKG_VERSION")})
        )
    );
}

#[test]
fn unsupported_platform_and_invalid_selector_fail_before_connecting() {
    let other = if cfg!(windows) { "x11" } else { "win32" };
    let platform = PLATFORM;
    assert_eq!(
        run(&["worker", "--platform", other]),
        (
            false,
            json!({"error":"Unsupported native platform on this host"})
        )
    );
    assert_eq!(
        run(&[
            "worker",
            "--platform",
            platform,
            "--process-name",
            "../python3"
        ]),
        (false, json!({"error":"Invalid native window selector"}))
    );
}

#[cfg(target_os = "macos")]
#[test]
fn enhanced_ax_modes_require_pid_before_accessibility_lookup() {
    for (mode, expected) in [
        ("swiftui", "Explicit PID required for AX mode"),
        ("electron", "Explicit PID required for AX mode"),
        ("invalid", "Invalid macOS AX mode"),
    ] {
        assert_eq!(
            run(&[
                "worker",
                "--platform",
                "macos",
                "--title",
                "Picidae A",
                "--ax-mode",
                mode
            ]),
            (false, json!({"error":expected}))
        );
    }
}
