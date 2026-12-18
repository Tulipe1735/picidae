# RQ3 · Native worker performance and foreground interference

Rust completed the first accessible read **8.94× faster** at the median and the two-step semantic workflow **1.50× faster**. Python's median worker peak RSS was **4.61–6.05×** Rust's across the five scenarios. All 150 native trials passed. All 15 global clicks caused focus loss and left a median of 7 of 48 characters in the typist.

## Latency in milliseconds

| Scenario | Rust p50 / p95 | Python p50 / p95 | Factor | Paired Δ [95% CI] | Exact p |
| --- | ---: | ---: | ---: | ---: | ---: |
| cold-start-read | 7.69 / 8.70 | 68.76 / 75.60 | 8.938× | 61.07 [58.75, 65.23] | 0.00006103515625 |
| tier1-semantic | 7.75 / 8.48 | 11.60 / 12.40 | 1.498× | 4.00 [3.54, 4.45] | 0.00006103515625 |
| tier2-noise-gate | 716.88 / 718.91 | 732.82 / 734.52 | 1.022× | 16.00 [15.46, 16.51] | 0.0067138671875 |
| tier2-canvas-restore | 1006.66 / 1008.29 | 1027.91 / 1029.79 | 1.021× | 21.09 [20.10, 22.00] | 0.00006103515625 |
| takeover-preempt | 0.2952 / 0.3939 | 0.3858 / 0.6077 | 1.307× | 0.1061 [0.0761, 0.1657] | 0.00042724609375 |

Each row contains 15 matched pairs. The clocks cover spawn through first read, both actions for the three workflows, or observed activation through cancellation for takeover. A factor above 1 favors Rust. Positive paired differences indicate lower Rust latency. Interpret the takeover difference in light of observer scheduling uncertainty.

Simulated perception totals 500 ms for blinking GTK and 750 ms for Canvas with its retry. Perception and visual settling together account for a median of 98.2% / 96.5% of GTK workflow time and 99.0% / 97.2% of Canvas time (Rust / Python). These waits limit end-to-end speedups.

## Worker peak RSS in MiB

| Scenario | Rust p50 / p95 | Python p50 / p95 | Factor | Paired Δ [95% CI] | Exact p |
| --- | ---: | ---: | ---: | ---: | ---: |
| cold-start-read | 4.66 / 6.65 | 28.20 / 28.42 | 6.052× | 23.52 [22.87, 23.67] | 0.00006103515625 |
| tier1-semantic | 4.70 / 6.71 | 28.28 / 28.37 | 6.017× | 23.54 [21.83, 23.66] | 0.00006103515625 |
| tier2-noise-gate | 6.38 / 8.28 | 30.56 / 30.80 | 4.788× | 24.13 [24.04, 24.32] | 0.00006103515625 |
| tier2-canvas-restore | 6.73 / 7.35 | 31.07 / 31.39 | 4.614× | 24.38 [24.26, 24.48] | 0.00006103515625 |
| takeover-preempt | 6.21 / 8.17 | 30.11 / 30.38 | 4.844× | 23.88 [23.78, 23.94] | 0.00006103515625 |

## Non-interference and correctness

| Scenario | Backend | Pass | Exact 48/48 | Typed p50 [range] | Trials losing focus |
| --- | ---: | ---: | ---: | ---: | ---: |
| tier1-semantic | rust | 15/15 | 15/15 | 48 [48, 48] | 0/15 |
| tier1-semantic | python | 15/15 | 15/15 | 48 [48, 48] | 0/15 |
| tier1-semantic | global-xdotool | 15/15 | 0/15 | 7 [7, 7] | 15/15 |
| tier2-noise-gate | rust | 15/15 | 15/15 | 48 [48, 48] | 0/15 |
| tier2-noise-gate | python | 15/15 | 15/15 | 48 [48, 48] | 0/15 |
| tier2-canvas-restore | rust | 15/15 | 15/15 | 48 [48, 48] | 0/15 |
| tier2-canvas-restore | python | 15/15 | 15/15 | 48 [48, 48] | 0/15 |

- All 30 cold reads found the accessible target. The 30 semantic workflows sampled zero frames.
- Across 30 blinking GTK workflows, reported peak noise MAD was 0.79 in every trial. No false stale retry occurred.
- All 30 Canvas workflows rejected the restored first frame, retried once and confirmed both pixel dispatches visually without moving the pointer.
- All 90 native workflows passed both Oracle checks. All 30 takeovers aborted with `User takeover`, with zero misdispatches (0/15 per backend).

## Median step times in milliseconds and frame counts

| Scenario | Worker | Attempt | Prepare | Gate | Dispatch | Settle | In-flight frames |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| tier1-semantic | rust | fill | — | 4 | 0 | 0 | — |
| tier1-semantic | rust | click | — | 3 | 0 | 0 | — |
| tier1-semantic | python | fill | — | 5 | 0 | 0 | — |
| tier1-semantic | python | click | — | 4 | 1 | 0 | — |
| tier2-noise-gate | rust | fill | 1 | 4 | 0 | 81 | 5 |
| tier2-noise-gate | rust | click | 1 | 4 | 0 | 122 | 5 |
| tier2-noise-gate | python | fill | 6 | 6 | 0 | 82 | 5 |
| tier2-noise-gate | python | click | 3 | 6 | 1 | 123 | 4 |
| tier2-canvas-restore | rust | stale | 1 | 1 | — | — | 4 |
| tier2-canvas-restore | rust | fill | 1 | 1 | 0 | 123 | 4 |
| tier2-canvas-restore | rust | click | 1 | 1 | 0 | 123 | 5 |
| tier2-canvas-restore | python | stale | 6 | 2 | — | — | 4 |
| tier2-canvas-restore | python | fill | 3 | 3 | 1 | 124 | 4 |
| tier2-canvas-restore | python | click | 3 | 4 | 0 | 124 | 4 |

Gate denotes the Tier 1 semantic gate or Tier 2 commit gate. The stale row records the rejected first fill attempt. The following fill row covers its retry. A dash denotes an inapplicable stage.

## What the clocks measure

- Each row uses a new Xvfb display (1280 × 900 × 24), Openbox, session bus, AT-SPI registry, fixture and temporary home. A pair shares a scenario and run index. Rust runs first on odd indices and Python first on even indices. The global click probe follows each semantic pair. Processes run sequentially on a shared host.
- **Cold read** starts immediately before worker spawn and ends on the first decoded `read` response. The GTK fixture must expose the empty Title and Waiting state over AT-SPI. Filesystem caches remain warm. The other scenarios start with an untimed read, including the check that Canvas has no accessibility tree.
- **Workflow** spans both awaited actions, filling Title with Sample and clicking Preview. It includes routing, IPC, simulated perception, retries and settling. It excludes fixture startup, the initial read, waiting for the typist to finish and Oracle evaluation. Both workers use the same Node adapter and production `windowPerformer`. The fixture plan's value and appears checks must both pass against AT-SPI or the independent Canvas state file.
- **Vision** uses fixed fixture coordinates and a 250 ms timer per attempt. No inference or network calls occur. The GTK indicator toggles every 120 ms. In the first Canvas attempt the window changes from 400 × 192 to 490 × 180 for 120 ms and returns before commit. Revision 3 must invalidate that attempt. Both completed Canvas steps must report XSendEvent delivery with `confirmed_visual` and an unchanged pointer.
- **Stage times** are worker-reported integer milliseconds. A zero can reflect rounding. Prepare (`captureMs`) includes PNG encoding. The separate prepare round trip also covers base64 serialization, pipes and JSON parsing. Observed counts include the commit observation. In-flight counts subtract that frame per attempt. MAD is the worker's maximum reported noise measure.
- **Typing** sends 48 characters to the foreground CU Typist with xdotool (delay argument 14 ms for semantic and control, 64 ms for longer vision workflows). Actions run during the stream. The probe checks the exact final string, counts FocusOut events independently via Xlib and checks final focus. The positive control moves the global pointer and clicks the target entry during typing. A control pass means interference was detected.
- **Preemption** uses a pending locator and starts asynchronous `xdotool windowactivate --sync` after an 80 ms timer. An independent Xlib observer timestamps target FocusIn on receipt. The AbortSignal listener timestamps cancellation on the same Linux monotonic clock. The difference excludes launcher overhead and avoids blocking Node on xdotool exit. It includes observer and event-loop scheduling uncertainty, significant at sub-millisecond scale. Both timestamps are saved in nanoseconds. The reason must be User takeover, the command log must contain no dispatch-capable request and Canvas state must remain unchanged.
- **Memory** is the worker's Linux VmHWM in KiB divided by 1,024, read immediately before close. Takeover workers exit autonomously, so their high-water mark is sampled just before activation and can miss peaks during exit. These values exclude the parent, fixture, observer and display server.

## Statistical scope

Each distribution uses 15 trials per backend. Percentiles interpolate at (n − 1)p. SD uses n − 1. Speedup and memory factors divide the Python median by the Rust median. Differences subtract Rust from Python **within each pair** before taking the median. The percentile 95% interval resamples 15 pairs with replacement 2,000 times (LCG seed 0x51a7). The exact two-sided Wilcoxon signed-rank test drops zero differences, uses midranks for ties and enumerates sign sums by dynamic programming. P values are unadjusted. The test assumes independent pairs and symmetric differences under the null. Repeated runs on one machine, coarse stage timers and small tail samples limit generalization. No CPU affinity or cache flushing was applied.

The [summary](summary.json) includes p25, p50, p75, IQR width, p95, range, mean and SD, plus paired latency and memory comparisons. A null ratio denotes a zero Rust median. The [trial log](trials.jsonl) retains step traces, checks and timings. The comparison covers Linux X11 only. Windows executable interop was unavailable in this WSL session. [Windows 11 functional and takeover results](../cu/native.md) remain archived separately.

## Reproduction

Run from the repository root. The recorded environment used WSL2 Linux 5.15.167.4, 8 logical CPUs (Core i9-13980HX), Node 24.24.0, rustc 1.100.1, Python 3.12.3, GTK 3.24.41, Openbox 3.6.1, xdotool 3.20160805.1, Pillow 10.2.0 and python-xlib 0.33. The starting one-minute load average was 0.48. Rust sources and fixtures are from `ac32c00`. Python modules are extracted with git show from `9cd5d9e` into a temporary directory and run with bytecode writes disabled.

Rebuild these tables offline from the archived rows with Node alone. The tests also compare both generated files byte for byte after reversing the input rows.

```sh
node evals/cu-perf/analyze.mjs
node --test evals/cu-perf/*.test.mjs
```

For a fresh run, install Xvfb, xauth, Openbox, xdotool, D-Bus, GTK 3, AT-SPI 2, PyGObject, Pillow and python-xlib. The following Bash block uses the original host's provisioned sysroot. Omit the subshell's environment setup on an equivalently provisioned system.

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --release --locked --manifest-path crates/picidae-native/Cargo.toml
export CU_PERF_OUT="$PWD/runs/cu-perf-replication"
(
  repo=$PWD
  cd /home/tulipe/projects/picidae
  source runs/cu-live-WPztx0/env
  cd "$repo"
  export PYTHONPATH="$deps/lib/python3/dist-packages:$HOME/.cache/picidae-cu/py/lib/python3.12/site-packages"
  node evals/cu-perf/run.mjs
)
node evals/cu-perf/analyze.mjs "$CU_PERF_OUT"
```

Use the same output directory to resume. Each finished trial is appended and flushed immediately. Existing scenario/backend/index triples are skipped. By default the runner targets `results/cu-perf`, which already contains the complete archive. Use one runner per directory. Failed invariants stay in the log and prevent publishing a passing report.
