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

On macOS use `worker --platform macos --pid PID --title "Window title"`. The worker needs Accessibility permission. Check `capabilities` for `accessibility`, `semantic` and `vision`. The worker handles background AX reads, presses and full-value fills. Missing or ambiguous matches can request vision. Disabled or read-only controls are blocked. A failed mutation may have taken effect, so an uncertain receipt disables further writes. Activating any window in the target process ends the session. AX boxes use window-local points. Vision needs macOS 14.2+, a Swift 6 toolchain at build time, ScreenCaptureKit and existing screen recording permission. The worker checks permissions without prompting. There is no macOS overlay or production event injection.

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

A direct macOS action has `tier: 1` and `track: "ax"`. For explicit read-only inspection, send `{"command":"inspect_ax","limit":2000}`. The response contains `axTree` with a window-local node list, optional parent indices, label, identifier, scalar value, ownership, states, actions, bounds and read diagnostics. Secure field values are omitted. Never treat a partial result or a node index as authority to write. Raw trees can contain private text. Read back the resulting state before treating the test as passed. A `blocked` decision sends no input. If the worker reports `delivery: "uncertain"`, stop writing and check the target before deciding how to proceed.

### Cancelling a macOS session

A supervising application can call `session.cancel(error)` when its protected editor loses focus. A raw worker accepts the terminal command `{"command":"cancel"}` even while a request is outstanding. The stdin reader bypasses the ordinary queue and latches the stop. The worker publishes its terminal response first. It then stops the single window stream, wakes readers, and allows up to 250 ms for a remaining bridge call. The stop callback has a 500 ms budget, including pending startup. System waits do not hold the host lock. A stop requested during startup is latched and executed once if startup completes. Unconfirmed cleanup exits with code 2. The optional experiment-only `PICIDAE_STREAM_START_MARKER` must be an absolute path to a new file. It timestamps the initial start request for comparison with `startedCallbackNs` and the interrupt audit. In-flight mutations may have taken effect. Check the independent application state before starting a new session. The experiment logs the timing of foreground loss, cancellation and worker exit separately.

### Visual commands on X11, Windows and macOS

```jsonl
{"command":"prepare","op":"click","target":"Apply"}
{"command":"commit","seq":1,"point":{"status":"visible","x":100,"y":60}}
```

Use the actual sequence from `prepare` for `commit`. Points are physical pixels relative to the captured window. Only the local action or commit needs the fill value. A stale frame can be prepared again. A dispatch with uncertain delivery may already have taken effect.

On macOS, use the opaque `seq` returned by this worker. Each pending action is single-use and expires 30 seconds from preparation. `windowId` identifies the selected SCWindow, `windowRect` uses desktop points and the PNG uses physical pixels. A single-window filter omits shadows, the cursor and child windows. The worker pins the original AX objects and checks process identity, geometry, revision and ROI before dispatch. After resolving a candidate it waits for new frame evidence. Only one matching, enabled AX control at the point may receive the action. A target such as `Preview #preview` can require both the label and the identifier. Rebuilt nodes and conflicting hits are blocked. A visual dispatch reports `tier: 2` and `track: "ax"`. If a locator fails, close the worker to abandon its pending action. The TypeScript session handles this automatically.

The macOS worker advertises `captureBackend: "SCStream"`. It starts a screen-only stream lazily, reuses it between actions, and stops it on cancellation, EOF, error or ten seconds without a pending visual decision. A later visual request revalidates the original window ID. The stream uses a 20 Hz ceiling and queue depth 3. Identical BGRA frames update the timestamp without copying pixels to Rust on a periodic poll. New content still goes through ChangeGate and FrameRing. Skipped distinct updates invalidate the pending decision. An origin change causes a fresh scale check even when point dimensions match. A changed display scale invalidates the decision and requires a new stream bound to the original PID and window ID. A silent or stopped stream cannot authorize a commit. The optional exclusive `PICIDAE_STREAM_AUDIT` JSONL captures start and stop codes, counts and dimensions without any image data.

X11 requires Composite, a 24-bit BGRX capture, EWMH client and foreground properties, and local process identity in `/proc`. AT-SPI uses the accessibility bus when available. Pixel fills support printable ASCII on the first two keyboard levels. Windows pixel fills accept printable BMP text and require a Unicode child for non-ASCII input. Both pixel paths address only the bound window or its children.

The Windows overlay accepts `bind`, `locate`, `move`, `click`, `fill`, `stale`, `takeover`, and `done` events on stdin. Supply a physical `rect` of `[left, top, width, height]` with each bind. Close stdin to stop the overlay.
