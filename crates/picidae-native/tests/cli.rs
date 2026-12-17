use serde_json::{Value, json};
use std::{env, process::Command};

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
    let platform = if cfg!(windows) { "win32" } else { "x11" };
    assert_eq!(
        run(&["capabilities"]),
        (
            true,
            json!({"os":env::consts::OS,"platforms":[platform],"overlay":cfg!(windows),"version":env!("CARGO_PKG_VERSION")})
        )
    );
}

#[test]
fn unsupported_platform_and_invalid_selector_fail_before_connecting() {
    let other = if cfg!(windows) { "x11" } else { "win32" };
    let platform = if cfg!(windows) { "win32" } else { "x11" };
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
