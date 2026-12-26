#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export CARGO_TARGET_DIR="$HOME/.cache/picidae-guest"
export RUSTFLAGS="-C target-feature=+crt-static"
cargo build --locked --release --target x86_64-unknown-linux-gnu --manifest-path crates/picidae-native/Cargo.toml
