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

## macOS AX worker

On macOS use `worker --platform macos --pid PID --title "Window title"`. The worker needs Accessibility permission. Check `capabilities` for `accessibility`, `semantic` and `vision`. This stage supports only background AX reads, clicks and fills. An ambiguous or disabled control is blocked. A failed mutation may have taken effect, so an uncertain receipt disables further writes. Activating any window in the target process ends the session. Visual commands are unsupported. AX boxes use window-local points, with no screenshot or overlay.

The default `--ax-mode standard` keeps the original AX behavior. Two opt-in modes require a positive `--pid` and a unique background window. Both use the native worker without CDP.

- `--ax-mode swiftui` requests AXFocused on the selected editable field, checks its identity and geometry again, then writes the value. This can move the editor focus between documents in the background process. An AX value alone does not prove SwiftUI received the binding update.
- `--ax-mode electron` requests AXManualAccessibility in the target process and waits up to four seconds for an AXWebArea with children. This setting may persist in that process. A delayed value update is checked by polling the original element without repeating the write.

In experiment logs, `field_focus` or `manual_ax` and the corresponding `*_returned` events identify preparation. Only `dispatch` and `returned` count as the plan's write and click. See [SwiftUI and Electron results](../../results/cu/macos-frameworks.md).

The [macOS adapter guide](../../docs/macos-adapter.md) covers setup, CLI options and troubleshooting. The [AppKit trials](../../results/cu/macos.md) exercise two same-process documents and a separate foreground editor. The optional `PICIDAE_AX_AUDIT` path is created exclusively for one worker and holds action timing without text. Run tests on a dedicated interactive desktop.

## Worker protocol

Send one JSON object per line and wait for the response before sending another. An `interrupted` or `error` response ends the worker, including interruptions received while idle. All specified filters must match exactly one background window. An empty string or PID zero disables that filter. Title patterns use Rust regex syntax including inline flags such as `(?i)`. Lookaround and backreferences are unsupported.

```jsonl
{"command":"read"}
{"command":"act_semantic","op":"fill","target":"Title","value":"example"}
{"command":"act_semantic","op":"click","target":"Preview"}
```

On macOS use the semantic commands above. A dispatched action has `tier: 1` and `track: "ax"`. Read back the resulting state before treating the test as passed. A `blocked` decision sends no input. If the worker reports `delivery: "uncertain"`, stop writing and check the target before deciding how to proceed.

### Visual commands on X11 and Windows

```jsonl
{"command":"prepare","op":"click","target":"Apply"}
{"command":"commit","seq":1,"point":{"status":"visible","x":100,"y":60}}
```

Use the actual sequence from `prepare` for `commit`. Points are physical pixels relative to the captured window. Only the local action or commit needs the fill value. A stale frame can be prepared again. A dispatch with uncertain delivery may already have taken effect.

X11 requires Composite, a 24-bit BGRX capture, EWMH client and foreground properties, and local process identity in `/proc`. AT-SPI uses the accessibility bus when available. Pixel fills support printable ASCII on the first two keyboard levels. Windows pixel fills accept printable BMP text and require a Unicode child for non-ASCII input. Both pixel paths address only the bound window or its children.

The Windows overlay accepts `bind`, `locate`, `move`, `click`, `fill`, `stale`, `takeover`, and `done` events on stdin. Supply a physical `rect` of `[left, top, width, height]` with each bind. Close stdin to stop the overlay.
