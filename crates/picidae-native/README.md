# picidae-native

Build from this directory with stable Rust. The Linux build uses Rust clients for X11 and D-Bus and requires no X11 or AT-SPI development packages.

```sh
cargo test --locked
cargo build --release --locked
target/release/picidae-native --version
target/release/picidae-native capabilities
target/release/picidae-native worker --platform x11 --pid 1234 \
  --title 'Editor' --title-pattern '' --process-name '' \
  --mad-threshold 1.2 --roi-threshold 3.0
```

The native Windows build produces `target/release/picidae-native.exe`. Use `worker --platform win32` with the same selectors. Launch a separate `picidae-native.exe overlay` for visual feedback. On Linux, `overlay` exits successfully without opening a display.

To cross-build from Linux with a MinGW-w64 linker and binutils on PATH, run

```sh
rustup target add x86_64-pc-windows-gnu
cargo check --locked --target x86_64-pc-windows-gnu
cargo build --locked --release --target x86_64-pc-windows-gnu
```

The resulting executable is `target/x86_64-pc-windows-gnu/release/picidae-native.exe`. A WSL caller can spawn that executable directly.

## Worker protocol

Send one JSON object per line and wait for the response before sending another. All specified filters must match exactly one background window. An empty string or PID zero disables that filter. Title patterns use Rust regex syntax including inline flags such as `(?i)`. Lookaround and backreferences are unsupported.

```jsonl
{"command":"read"}
{"command":"act_semantic","op":"fill","target":"Title","value":"example"}
{"command":"prepare","op":"click","target":"Apply"}
{"command":"commit","seq":1,"point":{"status":"visible","x":100,"y":60}}
```

Use the actual sequence from `prepare` for `commit`. Points are physical pixels relative to the captured window. Only the local action or commit needs the fill value. A stale frame can be prepared again. A dispatch with uncertain delivery may already have taken effect. An `interrupted` or `error` response ends the worker, including interruptions received while idle.

X11 requires Composite, a 24-bit BGRX capture, EWMH client and foreground properties, and local process identity in `/proc`. AT-SPI uses the accessibility bus when available. Pixel fills support printable ASCII on the first two keyboard levels. Windows pixel fills accept printable BMP text and require a Unicode child for non-ASCII input. Both pixel paths address only the bound window or its children.

The Windows overlay accepts `bind`, `locate`, `move`, `click`, `fill`, `stale`, `takeover`, and `done` events on stdin. Supply a physical `rect` of `[left, top, width, height]` with each bind. Close stdin to stop the overlay.
