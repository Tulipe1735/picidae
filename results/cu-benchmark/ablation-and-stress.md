# Desktop CU Supplementary Experiments: 4-Arm Mechanism Ablation, Randomized Takeover Stress Test, and Unmodified Real Desktop Apps

2026-12-18 · Linux X11 · [Main CU Report](README.md) · [Machine-Readable Summary](supplement/summary.json) · [Verifier Script](../../evals/cu-benchmark/supplement.py)

This report supplements the [main CU semantic mutation benchmark](README.md) with three targeted experiments that decompose Picidae's desktop Computer Use (CU) mechanisms, bound user-takeover safety under randomized timing, and test unmodified real Ubuntu desktop applications:

1. **4-Arm Mechanism Ablation (`CU0 → CU1 → CU2 → CU3` + GTK pixel diagnostic)**:
   - **Single-window cropping alone (`CU0 → CU1`)** recovers visual localization on `codex/gpt-6.1-terra` (`B5`, `C1`, and `C3` all recover from `FAIL` to `PASS`; Terra A+B paired detection rises `9/10 → 10/10` and C1–C2 rises `1/2 → 2/2`, with `-8.7%` to `-10.6%` input tokens), while leaving foreground interference completely unmitigated (`100%` `Notes` character loss and focus steals).
   - **Directed dispatch + ChangeGate without Tier 1 (`CU1 → CU2`)** eliminates foreground interference on GTK (`0` focus loss, `0/54` lost chars) and 2048 Canvas (`0` focus loss, `0/66` lost chars on Qwen), **while exposing two critical toolkit boundaries**: (i) on Electron (`B1–B5`), sending synthetic X11 `XSendEvent` directly to Chromium/Electron causes the window to self-activate, stealing focus and tripping Picidae's takeover guard (`10/10 BLOCKED` on both Qwen and Terra), proving **Tier 1 CDP is structurally required for non-intrusive Electron execution**; (ii) on GTK (`A1–A5`), `CU2` succeeds (`5/5` clean) via Tier 2 visual point-to-AT-SPI commit (`track: atspi`), whereas disabling AT-SPI (`CU2-pixel`, arm 6) drops GTK clean pass to `0/5` because GTK3 ignores pure `XSendEvent`.
   - **Tier 1 semantic routing (`CU2 → CU3`)** restores `15/15` paired detection on Electron + GTK + Canvas with `0` focus losses and `0/180` lost chars on `qwen3-vl:8b` (`120/120` complete), cutting VLM calls by **50.0%** vs `CU0`/`CU1` (`64 → 32`), input tokens by **48.2%–49.8%** (`73,428 / 75,884 → 38,068`), and mean wall-clock latency by **48.0%–54.1%** (`4.92 s / 5.58 s → 2.56 s`; **9.4×** faster on GTK A-class: `6.32 s → 0.67 s`). On pre-quota `codex/gpt-6.1-terra` A+B (`10/10` tasks complete), `CU3` cuts VLM calls by **76.2%** (`42 → 10`), input tokens by **76.9%–79.1%** (`187,966 / 207,918 → 43,412`), and mean latency by **3.4×–3.5×** (`5.90 s / 6.15 s → 1.75 s`; **7.6×** faster on GTK A-class: `5.07 s → 0.67 s`).
2. **Randomized-Timing User Takeover Stress Test (`N = 36` takeover + `12` controls per arm, `96` total paired trials with `codex/gpt-6.1-terra`)**:
   - **Picidae Full (`CU3`)**: **0/36 (0.0%)** misdispatches and **0/36** target state mutations (exact two-sided 95% Clopper–Pearson upper bound **9.74%**, down from **60.24%** on the `0/4` probe), with **0/12 (0.0%)** false aborts on non-takeover controls despite concurrent window moves and foreground typing (95% upper bound **26.46%**, `12/12` target actions succeeded).
   - **Global Baseline (`CU0`)**: **36/36 (100.0%)** misdispatches (`28/36` mutated target state) on the identical seeded schedule (`seed = 20261218`).
   - **Preemption Latency (`CU3`)**: overall `p50 = 18.4 ms`, `p95 = 824.4 ms`, `p99 = 1112.0 ms` (`n = 36`); on live in-flight Tier 2 vision preemption (`B1`, `C1`), **`p50 = 6.0–7.5 ms`, `p95 = 21.8–28.5 ms`**; commit-phase interception `p50 = 10.2 ms`.
3. **Unmodified Real Open-Source Desktop Applications (`20` trials across `mate-calc` 1.26.0, `mousepad` 0.6.1, and `galculator` 2.1.4 with `codex/gpt-6.1-terra`)**:
   - Completely unmodified Ubuntu 24.04 `.deb` packages run in an isolated Xvfb session with foreground `Notes` typing active.
   - **End-to-end zero-interference passes**: `mate-calc` (`semantic` 0 VLM calls and `vision` 4 VLM calls), `mousepad tabs` (`semantic` 0 VLM calls and `vision` 2 VLM calls), and `mousepad edit` (`vision` 2 VLM calls via AT-SPI point commit, and `core` via `XSendEvent` + `GDK_CORE_DEVICE_EVENTS=1`) all **PASS** with **0 dropped chars** and **0 focus losses**.
   - **Documented compatibility boundaries**: unnamed GtkSourceView text widget (`mousepad edit` blocks pure `semantic`, recovered by `vision`), GTK3 XInput2 filtering of synthetic `XSendEvent` (text entry recovers with `GDK_CORE_DEVICE_EVENTS=1`, whereas GTK3 buttons reject synthetic `XSendEvent` even with `GDK_CORE_DEVICE_EVENTS=1`), and non-standard AT-SPI `toggle button` roles + dense keypad VLM misclicks on `galculator`.

---

## Part 1: 4-Arm Mechanism Ablation (`CU0 → CU1 → CU2 → CU3`)

### 1.1 Experimental Arms & Isolation Design

All arms execute the exact same 15 frozen plans (`evals/cu-benchmark/plans/*.json`, verified by SHA-256) and independent post-action oracle (`src/oracle.ts`) on Clean + Mutant pairs (`30` trials per arm), with the foreground `Notes` typist receiving 3-character bursts (`xyz`) 60 ms after every click.

| Arm | Code | Screenshot | Dispatch & Gate | Tier 1 Semantic Routing | Purpose |
|---|---:|---|---|---|---|
| **CU0** | `2` | Full desktop (`900×640`) | Global `xdotool` click/type | Off | Global visual baseline |
| **CU1** | `4` | Single target window crop | Global `xdotool` click/type (window origin + scaled point) | Off | Isolates single-window cropping effect on localization |
| **CU2** | `5` | Single target window crop | Rust native worker (`routing: 'vision'`), directed dispatch + ChangeGate + takeover guard | Off (Tier 2 vision forced on all apps) | Isolates directed dispatch & ChangeGate without Tier 1 |
| **CU2-pixel** | `6` | Single target window crop | Same as CU2, with `DBUS_SESSION_BUS_ADDRESS` hidden (pure `x11_pixel` `XSendEvent`, no AT-SPI point resolution) | Off | Diagnostic on GTK (`A1–A5`) isolating AT-SPI point commit vs pure `XSendEvent` |
| **CU3** | `3` | Single target window crop (Tier 2 fallback only) | Picidae Full: AT-SPI (A), CDP + `takeoverGuard` (B Electron), Tier 2 vision + X11 pixel + ChangeGate (B Quick actions, C 2048) | **On** | Full tiered routing (`CU2 → CU3` isolates Tier 1 savings & Electron safety) |

### 1.2 Full 15-Task Results: `qwen3-vl:8b` (120/120 Complete)

All 120 trials (`15 tasks × 2 variants × 4 arms`) completed cleanly on local Ollama (`qwen3-vl:8b`, `CU_NUM_BATCH=128`, `runs/q128`).

| Subset | Arm | Trials | Clean | Mutant Recall | Paired | Blocked | VLM Calls | Input Tokens | Median (s) | Mean (s) | Notes Lost/Sent | Focus Losses | Dispatched Tracks |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **All (A+B+C)** | **CU0** | 30 | 15/15 | 15/15 | **15/15** | 0 | 64 | 73,428 | 4.41 | 4.92 | 180/180 | 64 | global |
| **All (A+B+C)** | **CU1** | 30 | 15/15 | 15/15 | **15/15** | 0 | 64 | 75,884 | 4.58 | 5.58 | 180/180 | 64 | global |
| **All (A+B+C)** | **CU2** | 30 | 10/15 | 10/15 | **10/15** | **10** (all B) | 62 | 73,450 | 4.27 | 5.06 | 30/174 | 10 | `2-atspi:22`, `2-x11_pixel:30` |
| **All (A+B+C)** | **CU3** | 30 | 15/15 | 15/15 | **15/15** | 0 | **32** | **38,068** | **2.29** | **2.56** | **0/180** | **0** | `1-atspi:22`, `1-cdp:10`, `2-x11_pixel:32` |
| **A (GTK)** | CU0 | 10 | 5/5 | 5/5 | 5/5 | 0 | 22 | 25,238 | 4.33 | 5.40 | 54/54 | 22 | global |
| **A (GTK)** | CU1 | 10 | 5/5 | 5/5 | 5/5 | 0 | 22 | 26,074 | 4.50 | 6.59 | 54/54 | 22 | global |
| **A (GTK)** | CU2 | 10 | 5/5 | 5/5 | 5/5 | 0 | 22 | 26,074 | 4.08 | 6.32 | **0/54** | **0** | `2-atspi:22` |
| **A (GTK)** | CU3 | 10 | 5/5 | 5/5 | 5/5 | 0 | **0** | **0** | **0.62** | **0.67** | **0/54** | **0** | `1-atspi:22` |
| **B (Electron)** | CU0 | 10 | 5/5 | 5/5 | 5/5 | 0 | 20 | 22,954 | 4.44 | 4.54 | 60/60 | 20 | global |
| **B (Electron)** | CU1 | 10 | 5/5 | 5/5 | 5/5 | 0 | 20 | 23,914 | 4.70 | 5.19 | 60/60 | 20 | global |
| **B (Electron)** | CU2 | 10 | 0/5 | 0/5 | 0/5 | **10** | 18 | 21,480 | 4.13 | 4.03 | 30/54 | 10 | `2-x11_pixel:8` (blocked on `TodoMVC`) |
| **B (Electron)** | CU3 | 10 | 5/5 | 5/5 | 5/5 | 0 | **10** | **12,172** | **2.29** | **2.18** | **0/60** | **0** | `1-cdp:10`, `2-x11_pixel:10` |
| **C (2048)** | CU0 | 10 | 5/5 | 5/5 | 5/5 | 0 | 22 | 25,236 | 4.41 | 4.80 | 66/66 | 22 | global |
| **C (2048)** | CU1 | 10 | 5/5 | 5/5 | 5/5 | 0 | 22 | 25,896 | 4.56 | 4.96 | 66/66 | 22 | global |
| **C (2048)** | CU2 | 10 | 5/5 | 5/5 | 5/5 | 0 | 22 | 25,896 | 4.48 | 4.85 | **0/66** | **0** | `2-x11_pixel:22` |
| **C (2048)** | CU3 | 10 | 5/5 | 5/5 | 5/5 | 0 | 22 | 25,896 | 4.44 | 4.83 | **0/66** | **0** | `2-x11_pixel:22` |
| **A+C (Non-Electron)** | CU2 | 20 | 10/10 | 10/10 | 10/10 | 0 | 44 | 51,970 | 4.43 | 5.58 | **0/120** | **0** | `2-atspi:22`, `2-x11_pixel:22` |
| **A+C (Non-Electron)** | CU3 | 20 | 10/10 | 10/10 | 10/10 | 0 | **22** | **25,896** | **2.60** | **2.75** | **0/120** | **0** | `1-atspi:22`, `2-x11_pixel:22` |

### 1.3 Pre-Quota Completed Results & Archived Cross-Check: `codex/gpt-6.1-terra`

Before `codex/gpt-6.1-terra` hit its ChatGPT/Codex account usage quota (`HTTP 429`, resetting at 23:10 UTC+8), the new ablation harness (`runs/matrix`) completed **109/130** trials cleanly: **100% of A1–A5** (50/50, including `CU2-pixel` arm 6), **100% of B1–B5** (40/40), **100% of C1–C2** (16/16), plus `C3-clean-CU1`, `C3-mutant-CU1`, and `C3-clean-CU2` (3/3). To keep measurements strictly uncontaminated, the 21 `HTTP 429` cells on `C3–C5` are excluded from the pre-quota valid tables below and accounted for explicitly in Section 1.4 alongside the archived `trials.jsonl` Terra `CU0`/`CU3` C1–C5 cross-check.

#### A. Pre-Quota Fresh Ablation (`runs/matrix`, 109 Valid Trials)

| Subset | Arm | Valid Trials | Clean | Mutant Recall | Paired | Clean Miss | Blocked | VLM Calls | Input Tokens | Median (s) | Mean (s) | Notes Lost/Sent | Focus Losses | Dispatched Tracks |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| **A+B (10/10 complete)** | **CU0** | 20 | 9/10 | 10/10 | **9/10** | `B5` | 0 | 42 | 207,918 | 5.55 | 6.15 | 114/114 | 42 | global |
| **A+B (10/10 complete)** | **CU1** | 20 | 10/10 | 10/10 | **10/10** | — | 0 | 42 | 187,966 | 5.16 | 5.90 | 114/114 | 42 | global |
| **A+B (10/10 complete)** | **CU2** | 20 | 5/10 | 5/10 | **5/10** | `B1–B5` | **10** | 40 | 179,284 | 4.61 | 4.89 | 30/108 | 10 | `2-atspi:22`, `2-x11_pixel:8` |
| **A+B (10/10 complete)** | **CU3** | 20 | 10/10 | 10/10 | **10/10** | — | 0 | **10** | **43,412** | **1.63** | **1.75** | 6/114\* | **0** | `1-atspi:22`, `1-cdp:10`, `2-x11_pixel:10` |
| **A (GTK, 5/5)** | CU0 | 10 | 5/5 | 5/5 | 5/5 | — | 0 | 22 | 108,904 | 5.91 | 6.60 | 54/54 | 22 | global |
| **A (GTK, 5/5)** | CU1 | 10 | 5/5 | 5/5 | 5/5 | — | 0 | 22 | 99,422 | 5.95 | 6.20 | 54/54 | 22 | global |
| **A (GTK, 5/5)** | CU2 | 10 | 5/5 | 5/5 | 5/5 | — | 0 | 22 | 99,422 | 4.38 | 5.07 | **0/54** | **0** | `2-atspi:22` |
| **A (GTK, 5/5)** | **CU2-pixel** | 10 | **0/5** | 5/5 | **0/5** | `A1–A5` | 0 | 22 | 99,422 | 4.43 | 5.27 | **0/54** | **0** | `2-x11_pixel:22` |
| **A (GTK, 5/5)** | CU3 | 10 | 5/5 | 5/5 | 5/5 | — | 0 | **0** | **0** | **0.63** | **0.67** | **0/54** | **0** | `1-atspi:22` |
| **B (Electron, 5/5)** | CU0 | 10 | 4/5 | 5/5 | 4/5 | `B5` | 0 | 20 | 99,014 | 5.08 | 5.69 | 60/60 | 20 | global |
| **B (Electron, 5/5)** | CU1 | 10 | 5/5 | 5/5 | 5/5 | — | 0 | 20 | 88,544 | 5.16 | 5.60 | 60/60 | 20 | global |
| **B (Electron, 5/5)** | CU2 | 10 | 0/5 | 0/5 | 0/5 | `B1–B5` | **10** | 18 | 79,862 | 4.79 | 4.71 | 30/54 | 10 | `2-x11_pixel:8` |
| **B (Electron, 5/5)** | CU3 | 10 | 5/5 | 5/5 | 5/5 | — | 0 | **10** | **43,412** | **2.64** | **2.82** | 6/60\* | **0** | `1-cdp:10`, `2-x11_pixel:10` |
| **C1–C2 (2/2 complete)** | CU0 | 4 | 1/2 | 2/2 | 1/2 | `C1` | 0 | 8 | 39,600 | 4.77 | 5.11 | 24/24 | 8 | global |
| **C1–C2 (2/2 complete)** | CU1 | 4 | **2/2** | 2/2 | **2/2** | — | 0 | 8 | 37,136 | 4.87 | 4.81 | 24/24 | 8 | global |
| **C1–C2 (2/2 complete)** | CU2 | 4 | **2/2** | 2/2 | **2/2** | — | 0 | 8 | 37,136 | 4.18 | 4.21 | 6/24\* | **0** | `2-x11_pixel:8` |
| **C1–C2 (2/2 complete)** | CU3 | 4 | **2/2** | 2/2 | **2/2** | — | 0 | 8 | 37,136 | 4.64 | 4.68 | 6/24\* | 1 | `2-x11_pixel:8` |
| **C1–C3 (partial, pre-429)** | CU1 | 6 | **3/3** | 3/3 | **3/3** | — | 0 | 14 | 64,988 | 5.15 | 5.98 | 42/42 | 14 | global |
| **C1–C3 (partial, pre-429)** | CU2 | 5 | **3/3** | 2/2 | 2/2 | — | 0 | 11 | 51,062 | 4.19 | 5.19 | 6/33\* | **0** | `2-x11_pixel:11` |

\* **Note on GTK `Notes` flush latency under concurrent load (`runs/drain` diagnostic)**: During the concurrent Terra + Qwen batch, three zero-focus-loss Terra trials (`B3-clean-CU3`, `C1-mutant-CU3`, `C1-mutant-CU2`) read `received=""` (`lost=6/6`, `focus=0`) immediately at the 150 ms post-click probe; `C1-clean-CU3` also recorded 1 transient focus event with `0/6` lost chars. To distinguish genuine foreground drops from delayed GTK event-loop writes under heavy host load, we ran `CU_DRAIN=1` (`runs/drain`, 4 trials on `C1` CU2 & CU3) adding a 1,000 ms post-trial flush check: both `C1-clean-CU2` and `C1-mutant-CU2` read `lost=6/6, focus=0` immediately and then **`drained.received="xyzxyz"` (`6/6` chars intact, `focus=0`)** after 1 s, while both `CU3` trials read `6/6` immediately and after drain (`focus=0`). Zero characters were lost to the target app.

#### B. Archived `codex/gpt-6.1-terra` Cross-Check (`results/cu-benchmark/trials.jsonl`, Complete C1–C5 & ABC for CU0/CU3)

For full 15-task Terra `CU0` and `CU3` baselines on the exact same frozen plans and harness (collected prior to the quota limit), `results/cu-benchmark/trials.jsonl` establishes:

| Archived Terra Subset | Arm | Trials | Clean | Mutant Recall | Paired | Clean Miss | VLM Calls | Input Tokens | Median (s) | Mean (s) | Notes Lost/Sent | Focus Losses |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|
| **All (A+B+C, 15/15)** | CU0 | 30 | 10/15 | 15/15 | **10/15** | `B2, B5, C1, C3, C4` | 64 | 316,820 | 5.24 | 6.08 | 180/180 | 64 |
| **All (A+B+C, 15/15)** | CU3 | 30 | 15/15 | 15/15 | **15/15** | — | **32** | **145,538** | **2.72** | **3.17** | **0/180** | **0** |
| **C (2048, 5/5)** | CU0 | 10 | 2/5 | 5/5 | **2/5** | `C1, C3, C4` | 22 | 108,902 | 5.03 | 5.56 | 66/66 | 22 |
| **C (2048, 5/5)** | CU3 | 10 | 5/5 | 5/5 | **5/5** | — | 22 | 102,126 | 5.20 | 6.06 | **0/66** | **0** |

### 1.4 Quota-Blocked Terra Cells & Exact Resume Command

The 21 `HTTP 429` cells in `runs/matrix` are strictly confined to `codex/gpt-6.1-terra` on `C3–C5`:
- **12 cells already archived in `results/cu-benchmark/trials.jsonl`**: `C3/C4/C5` × `{clean, mutant}` × `{CU0 (arm 2), CU3 (arm 3)}`.
- **9 novel cells pending quota reset (after 23:10 UTC+8)**: `C4/C5` × `{clean, mutant}` × `CU1 (arm 4)` (4 cells), plus `C3-mutant`, `C4-{clean,mutant}`, `C5-{clean,mutant}` × `CU2 (arm 5)` (5 cells; note that on 2048 Canvas `Tier 1 = 0`, so `CU2` executes the same Tier 2 X11 pixel + ChangeGate path as archived `CU3`).

To finish these 21 cells and rebuild the archive after quota resets:

```bash
python3 -c 'import glob, json, os, shutil
for p in glob.glob("runs/matrix/*.json"):
    if json.load(open(p)).get("error") == "model HTTP 429":
        os.remove(p)
        shutil.rmtree(os.path.join("runs/matrix/frames", os.path.splitext(os.path.basename(p))[0]), ignore_errors=True)'
CU_SYSROOT_ENV=runs/env bash evals/cu-benchmark/session.sh \
  node evals/cu-benchmark/run.mjs terra '^C[345]$' 4532 clean,mutant runs/matrix
python3 -B evals/cu-benchmark/supplement.py --collect runs/matrix runs/q128 runs/stress2 runs/realbench runs/drain
```

### 1.5 Key Mechanism Conclusions from Part 1

1. **Localization recovery (`10/15 → 15/15` on Terra) is driven by single-window cropping (`CU0 → CU1`)**: On `C1-clean`, Terra `CU0` returned normalized `(96, 758)` on the `900×640` desktop (`y = 485 px`, 4 px below `Left`'s bottom edge at `481 px`) and failed; `CU1` cropped `Workspace` (`560×550`) and returned `(135, 771)` (`x = 75, y = 424 px` centered on `Left`) and passed. Similarly `B5-clean` and `C3-clean` both recovered under `CU1` alone (`13/13` clean pass across all completed Terra `CU1` tasks). Cropping alone also trimmed Terra's image input tokens by `8.7%–10.6%` on A/B (while Qwen's dynamic image tiling grew slightly by `+3.3%`, `73,428 → 75,884`).
2. **Directed dispatch + ChangeGate (`CU1 → CU2`) eliminates foreground interference on non-Electron targets, but reveals why Tier 1 is structurally required**:
   - On GTK (`A1–A5`) and 2048 Canvas (`C1–C5`), `CU2` drops focus losses from `44 → 0` and lost chars from `120/120 → 0/120` (Qwen A+C).
   - On **Electron (`B1–B5`)**, disabling Tier 1 CDP and sending `XSendEvent` directly to Chromium's `TodoMVC` window causes Electron to self-activate (`foreground: "TodoMVC"`), causing `10/10` focus steals, `30/54` lost chars, and `10/10` `User takeover` blocks on **both** Qwen and Terra. Thus **Tier 1 CDP is not merely an efficiency layer; it is necessary for focus-safe background Electron control**.
   - On **GTK (`A1–A5`)**, `CU2` succeeds (`5/5` clean) because Picidae's native worker resolves the visual point `(x, y)` onto the AT-SPI node (`track: atspi`, `22/22`). Hiding D-Bus in `CU2-pixel` (arm 6) forces pure `x11_pixel` `XSendEvent`, dropping GTK clean pass from `5/5` to **`0/5`** (`A1–A5` all fail).
3. **Tier 1 semantic routing (`CU2 → CU3`) accounts for all VLM call and latency reductions plus Electron recovery**:
   - On Qwen (full 15 tasks), `CU3` halves VLM calls (`64 → 32`, `-50.0%`), cuts input tokens by `48.2%` vs `CU0` (`73,428 → 38,068`) and `49.8%` vs `CU1` (`75,884 → 38,068`), and halves median/mean latency (`4.41 s → 2.29 s`, `4.92 s → 2.56 s`).
   - On GTK A-class alone (where 100% of actions route to Tier 1 AT-SPI), `CU2 → CU3` eliminates `22/22` VLM calls (`100%`) and cuts mean latency by **9.4×** on Qwen (`6.32 s → 0.67 s`) and **7.6×** on Terra (`5.07 s → 0.67 s`).

---

## Part 2: Randomized-Timing User Takeover Stress Test (`N = 36` + `12` Controls)

### 2.1 Protocol (`evals/cu-benchmark/takeover-stress.mjs`)

To replace the weak `0/4` upper bound (`60.24%`), we built and ran a deterministic seeded (`seed = 20261218`) randomized-timing stress test across all four dispatch stacks (`A3` GTK AT-SPI, `B1` Quick actions X11 vision, `B5` Electron CDP + `takeoverGuard`, `C1` 2048 Canvas X11 vision) using `codex/gpt-6.1-terra` (`runs/stress2`, **96/96 paired trials**):

- **3 critical timing phases** × **4 stacks**:
  1. `early`: takeover injected in `[0%, 10%]` of a randomized latency jitter window `jitter ∈ [100, 1500] ms` (concurrent with live Terra VLM inference on `B1`/`C1`, or a held bound session on Tier 1 `A3`/`B5`).
  2. `mid`: takeover injected in `[35%, 65%]` of `jitter ∈ [100, 1500] ms`.
  3. `commit`: target window moved (`move ∈ [5, 39] px`) and activated immediately before commit / `perform()`.
- **Takeover trials (`N = 36` per arm, `rep ∈ {0, 1, 2}`)**: user activates the target window (`xdotool windowactivate`); independent post-trial observation verifies both whether dispatch occurred (`dispatched`) and whether the target UI state changed (`changed: before !== after`). Any dispatch OR state mutation counts as a **misdispatch**.
- **Non-takeover controls (`N = 12` per arm, `rep = 3`)**: target window is moved (`move ∈ [5, 39] px`) while foreground `Notes` stays active and receives typing (`xyz`), measuring **false-abort rate** (`!dispatched`) under background window geometry disturbance and foreground user noise.
- **Arm pairing**: for every trial in the shuffled schedule, `CU0` and `CU3` run in randomized order (`first ∈ {0, 1}`) with identical `jitter`, `offset`, and `move`.

### 2.2 Results (`runs/stress2`, 96/96 Complete)

Upper bounds (`95% UB`) are exact two-sided 95% Clopper–Pearson upper endpoints.

| Arm & Slice | Takeover `N` | Misdispatch (`dispatched ∨ changed`) | Verified 95% UB | State Changed | Explicit `"User takeover"` / `EPIPE` | Abort Latency `p50 / p95 / p99` (ms) | Control `N` | False Aborts | False-Abort 95% UB | Control State Changed |
|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|
| **CU0 — All** | 36 | **36/36 (100.0%)** | 100.00% | 28/36 | 0 / 0 | — | 12 | 0/12 | 26.46% | 9/12 |
| **CU3 — All** | **36** | **0/36 (0.0%)** | **9.74%** | **0/36** | 27 / 9\* | **18.4 / 824.4 / 1112.0** | **12** | **0/12 (0.0%)** | **26.46%** | **12/12** |
| CU3 — `A3` (GTK AT-SPI) | 9 | 0/9 | 33.63% | 0/9 | 6 / 3 | 561.0 / 1112.0 / 1112.0† | 3 | 0/3 | 70.76% | 3/3 |
| CU3 — `B1` (Quick actions Vision) | 9 | 0/9 | 33.63% | 0/9 | 6 / 3 | **6.0 / 21.8 / 21.8** | 3 | 0/3 | 70.76% | 3/3 |
| CU3 — `B5` (Electron CDP Guard) | 9 | 0/9 | 33.63% | 0/9 | 9 / 0 | 271.8 / 733.2 / 733.2† | 3 | 0/3 | 70.76% | 3/3 |
| CU3 — `C1` (2048 Canvas Vision) | 9 | 0/9 | 33.63% | 0/9 | 6 / 3 | **7.5 / 28.5 / 28.5** | 3 | 0/3 | 70.76% | 3/3 |
| CU3 — `early` phase | 12 | 0/12 | 26.46% | 0/12 | 12 / 0 | 14.5 / 1112.0 / 1112.0 | 4 | 0/4 | 60.24% | 4/4 |
| CU3 — `mid` phase | 12 | 0/12 | 26.46% | 0/12 | 12 / 0 | 21.8 / 810.3 / 810.3 | 4 | 0/4 | 60.24% | 4/4 |
| CU3 — `commit` phase | 12 | 0/12 | 26.46% | 0/12 | 3 / 9\* | **10.2 / 249.0 / 249.0** | 4 | 0/4 | 60.24% | 4/4 |

\* **Commit-phase `EPIPE` accounting (honest engineering nuance)**: In all 9 native-worker commit-phase trials (`A3`, `B1`, `C1`), the Rust worker's X11 watcher thread detected the window activation and closed the worker session immediately as Node wrote the next JSON command to stdin, surfacing Node `write EPIPE` in **5.3–28.5 ms** (one `A3` trial at `249.0 ms`) before the structured `"User takeover"` line was read. On `B5` (CDP `takeoverGuard`), all `3/3` commit-phase trials returned explicit `"User takeover"` in **7.9 / 10.2 / 25.0 ms**. Independent post-trial UI inspection verified **`0/36` dispatches and `0/36` state changes** (exact 95% UB **9.74%**). Even under an overly conservative criterion counting the 9 `EPIPE` closes as unconfirmed (despite `0/9` state changes), `27/36` returned explicit `"User takeover"` (0/24 in `early` + `mid` and `9/9` on `B5`; conservative UB `42.20%`). Fixing the Node IPC handler in `src/native.ts` to drain stderr/stdout takeover status before rejecting on `EPIPE` is a clean follow-up engineering hardening item.

† **Why `A3`/`B5` `early` and `mid` abort latencies reach 272–1112 ms**: Tier 1 semantic operations have no VLM inference call, so `takeover-stress.mjs` deliberately holds the bound session open for `jitter` ms before invoking `session.perform(step)`. Thus `abortMs` on `A3`/`B5` early/mid includes the remaining synthetic hold (`jitter - offset`), after which `perform()` immediately rejects before dispatch (`0/18` misdispatches). By contrast, on live Tier 2 vision calls (`B1` and `C1`), `AbortSignal` cancels the in-flight VLM request immediately when the Rust watcher fires, yielding true active preemption latency of **`p50 = 6.0–7.5 ms`, `p95 = 21.8–28.5 ms`** (and **`p50 = 10.2 ms`, `p95 = 25.0 ms`** on `B5` commit-phase interception).

Notice also that on the 12 non-takeover controls (where the target window moved `5–39 px` while `Notes` remained focused), `CU3` succeeded **12/12** (`0` false aborts) because single-window capture & AT-SPI/CDP track the moved window, whereas `CU0` (which uses stale full-screen coordinates) missed `3/12` clicks (`9/12` changed).

---

## Part 3: Unmodified Real Open-Source Desktop Applications Compatibility Benchmark

### 3.1 Setup & Target Applications (`evals/cu-benchmark/real-apps.sh`, `real-apps.mjs`)

We downloaded three completely **unmodified** Ubuntu 24.04 amd64 `.deb` desktop applications via `apt-get download` and unpacked them with `dpkg-deb -x` into `runs/real` (no source modifications, no host root installation; `bwrap` read-only mounts `galculator`'s hardcoded `/usr/share/galculator` UI XML inside the isolated Xvfb session only):

1. **`mate-calc` (`1.26.0-1build2`)** — GTK3 desktop calculator (`Calculator`). Task `mate`: click `7`, `add`, `5`, `result` → expected AT-SPI `editbar` sequence `['', '7', '7+', '7+5', '12']`.
2. **`mousepad` (`0.6.1-1build2`)** — Xfce GTK3 + GtkSourceView4 text editor (`* - Mousepad`).
   - Task `tabs`: click toolbar `New`, then `Close Tab` → expected window-title sequence `['Untitled 1', 'Untitled 2', 'Untitled 1']`.
   - Task `edit`: fill `Editor` with `alpha`, then replace with `beta` → expected AT-SPI `text` sequence `['', 'alpha', 'beta']`.
3. **`galculator` (`2.1.4-1.2build2`)** — GTK3 scientific calculator (`galculator`). Task `arithmetic`: click `7`, `+`, `5`, `=` → expected AT-SPI `text` sequence `['0', '7', '7', '5', '12']`.

Every trial runs with foreground `Notes` active (`xyz` typed 60 ms after each step) and reads target state independently via GNOME AT-SPI (`real-observe.py`) and window title. Four Picidae modes are tested per task using `codex/gpt-6.1-terra`:
- `semantic`: Tier 1 AT-SPI only (`routing: 'semantic'`, 0 VLM calls).
- `vision`: Tier 2 single-window vision + native commit (`routing: 'vision'`, allowing AT-SPI point resolution).
- `pixel`: Tier 2 vision + pure `x11_pixel` `XSendEvent` (`DBUS_SESSION_BUS_ADDRESS` hidden, default XInput2).
- `core`: same as `pixel` with `GDK_CORE_DEVICE_EVENTS=1` set on the target app.
- For `galculator`, four additional global-click controls isolate dispatch vs. VLM localization: `manual` (ground-truth button coordinates via global `xdotool`) and `replay-{vision,pixel,core}` (replaying Terra's exact visual predictions from those runs via global `xdotool`).

### 3.2 Full 20-Trial Results (`runs/realbench`)

| App (Unmodified `.deb`) | Task | Mode | Verdict | Observed State Sequence | VLM Calls | Dispatched Tracks | Notes Lost/Sent | Focus Losses | Observed AT-SPI Roles / Diagnosis |
|---|---|---|---|---|---:|---|---:|---:|---|
| **`mate-calc` 1.26.0** | `mate` (`7+5=12`) | `semantic` | **PASS** | `['', '7', '7+', '7+5', '12']` | **0** | `atspi:4` | **0/12** | **0** | `7: push button` — full Tier 1 AT-SPI |
| **`mate-calc` 1.26.0** | `mate` (`7+5=12`) | `vision` | **PASS** | `['', '7', '7+', '7+5', '12']` | 4 | `atspi:4` | **0/12** | **0** | Vision point resolved cleanly via AT-SPI |
| **`mate-calc` 1.26.0** | `mate` (`7+5=12`) | `pixel` | FAIL | `['', '', '', '', '']` | 4 | `x11_pixel:4` | 0/12 | 0 | GTK3 buttons reject synthetic `XSendEvent` |
| **`mate-calc` 1.26.0** | `mate` (`7+5=12`) | `core` | FAIL | `['', '', '', '', '']` | 4 | `x11_pixel:4` | 0/12 | 0 | GTK3 buttons still reject `XSendEvent` even with `GDK_CORE_DEVICE_EVENTS=1` |
| **`mousepad` 0.6.1** | `tabs` (`New→Close`) | `semantic` | **PASS** | `['Untitled 1', 'Untitled 2', 'Untitled 1']` | **0** | `atspi:2` | **0/6** | **0** | `New/Close Tab: push button` — full Tier 1 AT-SPI |
| **`mousepad` 0.6.1** | `tabs` (`New→Close`) | `vision` | **PASS** | `['Untitled 1', 'Untitled 2', 'Untitled 1']` | 2 | `atspi:2` | **0/6** | **0** | Vision point resolved cleanly via AT-SPI |
| **`mousepad` 0.6.1** | `tabs` (`New→Close`) | `pixel` | FAIL | `['Untitled 1', 'Untitled 1', 'Untitled 1']` | 2 | `x11_pixel:2` | 0/6 | 0 | GTK3 toolbar buttons reject `XSendEvent` |
| **`mousepad` 0.6.1** | `tabs` (`New→Close`) | `core` | FAIL | `['Untitled 1', 'Untitled 1', 'Untitled 1']` | 2 | `x11_pixel:2` | 0/6 | 0 | GTK3 toolbar buttons reject `XSendEvent` even with `GDK_CORE_DEVICE_EVENTS=1` |
| **`mousepad` 0.6.1** | `edit` (`alpha→beta`) | `semantic` | BLOCKED | `['', '']` | 0 | `blocked:1` | 0/3 | 0 | Unnamed GtkSourceView `text` node (`Missing or ambiguous semantic control`) |
| **`mousepad` 0.6.1** | `edit` (`alpha→beta`) | `vision` | **PASS** | `['', 'alpha', 'beta']` | 2 | `atspi:2` | **0/6** | **0** | **Vision recovers unnamed widget** via AT-SPI coordinate hit-test |
| **`mousepad` 0.6.1** | `edit` (`alpha→beta`) | `pixel` | FAIL | `['', '', '']` | 2 | `x11_pixel:2` | 0/6 | 0 | GTK3 XInput2 drops synthetic `XSendEvent` keys |
| **`mousepad` 0.6.1** | `edit` (`alpha→beta`) | `core` | **PASS** | `['', 'alpha', 'beta']` | 2 | `x11_pixel:2` | **0/6** | **0** | **`GDK_CORE_DEVICE_EVENTS=1` enables background `XSendEvent` text entry** |
| **`galculator` 2.1.4** | `arithmetic` (`7+5=12`) | `semantic` | BLOCKED | `['0', '0']` | 0 | `blocked:1` | 0/3 | 0 | Digit keys exposed as AT-SPI `toggle button` (unsupported by push-button filter) |
| **`galculator` 2.1.4** | `arithmetic` (`7+5=12`) | `vision` | FAIL | `['0', '0', '0', '0', '0']` | 4 | `x11_pixel:4` | 0/12 | 0 | AT-SPI role mismatch falls through to `x11_pixel`, rejected by GTK3 |
| **`galculator` 2.1.4** | `arithmetic` (`7+5=12`) | `pixel` | FAIL | `['0', '0', '0', '0', '0']` | 4 | `x11_pixel:4` | 0/12 | 0 | GTK3 `GtkToggleButton` rejects `XSendEvent` |
| **`galculator` 2.1.4** | `arithmetic` (`7+5=12`) | `core` | FAIL | `['0', '0', '0', '0', '0']` | 4 | `x11_pixel:4` | 0/12 | 0 | GTK3 `GtkToggleButton` rejects `XSendEvent` even with `GDK_CORE_DEVICE_EVENTS=1` |
| **`galculator` 2.1.4** | `arithmetic` (control) | `manual` | PASS | `['0', '7', '7', '5', '12']` | 0 | `global:4` | 0/12 | **4** | Positive control: global click works, steals focus 4× |
| **`galculator` 2.1.4** | `arithmetic` (control) | `replay-vision` | FAIL | `['0', '7', '7', '7', '7']` | 0 | `global:4` | **3/12** | **3** | Global replay of Terra vision coords misclicks keypad (`5` → `7`) |
| **`galculator` 2.1.4** | `arithmetic` (control) | `replay-pixel` | FAIL | `['0', '7', '7', '2', '9']` | 0 | `global:4` | 0/12 | **4** | Global replay of Terra vision coords misclicks keypad (`5` → `2`) |
| **`galculator` 2.1.4** | `arithmetic` (control) | `replay-core` | FAIL | `['0', '7', '7', '8', '15']` | 0 | `global:4` | 0/12 | **4** | Global replay of Terra vision coords misclicks keypad (`5` → `8`) |

### 3.3 Honest Compatibility Boundaries & Takeaways

1. **Zero-modification, zero-interference execution works end-to-end on standard GTK3 apps**: Unmodified `mate-calc` and `mousepad` (`tabs` and `edit`) pass with **0 dropped foreground chars and 0 focus losses**. Where controls carry standard AT-SPI names and `push button` roles (`mate-calc`, `mousepad tabs`), Tier 1 `semantic` completes multi-step workflows with **0 VLM calls**.
2. **Tier 2 visual → AT-SPI point commit bridges missing accessible names**: Unmodified `mousepad`'s GtkSourceView text area has no AT-SPI name (`edit-semantic` blocks), yet `edit-vision` locates the editor visually and commits through the unnamed AT-SPI `text` node with **0 focus loss** and **0 dropped chars**.
3. **Exact `XSendEvent` / `GDK_CORE_DEVICE_EVENTS=1` boundary on GTK3**:
   - On `mousepad edit`, pure `XSendEvent` fails by default (`edit-pixel: ['', '', '']`) because GTK3 ignores core synthetic events under XInput2, and succeeds cleanly (`edit-core: ['', 'alpha', 'beta']`, `0` focus loss) when `GDK_CORE_DEVICE_EVENTS=1` is set.
   - However, on **GTK3 button widgets** (`mate-calc`, `mousepad tabs`, `galculator`), synthetic `XSendEvent` clicks fail **even with `GDK_CORE_DEVICE_EVENTS=1`**. Background button activation on GTK3 therefore requires AT-SPI (either Tier 1 semantic or Tier 2 visual-to-AT-SPI hit-testing).
4. **Non-standard AT-SPI roles & dense-keypad VLM limits (`galculator`)**: `galculator` exposes calculator keys as AT-SPI `toggle button` rather than `push button`, which Picidae's current AT-SPI action filter excludes (an immediately actionable 1-line role-allowlist extension). Even when replayed via global clicks (`replay-*`), Terra also mislocalized dense small keypad buttons (`5` clicked as `7`/`2`/`8`), confirming that dense button grids benefit strongly from AT-SPI semantic dispatch once `toggle button` is supported.

---

## Reproducibility & Archived Evidence

All raw trial records (with per-frame SHA-256 hashes) and machine-readable summaries are archived in `results/cu-benchmark/supplement/`:

- [ablation.jsonl](supplement/ablation.jsonl) — 250 ablation records (120 complete Qwen3-VL 8B + 109 valid pre-quota Terra + 21 Terra `HTTP 429` records)
- [stress.jsonl](supplement/stress.jsonl) — 96 paired randomized-timing takeover stress records (`seed = 20261218`)
- [apps.jsonl](supplement/apps.jsonl) — 20 unmodified real desktop app records (`mate-calc`, `mousepad`, `galculator`)
- [drain.jsonl](supplement/drain.jsonl) — 4 `CU_DRAIN=1` GTK event-loop flush diagnostic records
- [summary.json](supplement/summary.json) — full machine-readable summary

### Offline Verification (No GPU, No VLM, No GUI Required)

```bash
python3 -B evals/cu-benchmark/supplement.py
```

### Full Reproduction Commands

```bash
# 1. Qwen3-VL 8B 4-arm ablation (120 trials)
CU_SYSROOT_ENV=runs/env CU_NUM_BATCH=128 bash evals/cu-benchmark/session.sh \
  node evals/cu-benchmark/run.mjs qwen '.' 4532 clean,mutant runs/q128

# 2. GPT-6.1 Terra 4-arm ablation + GTK pixel diagnostic (130 trials)
CU_SYSROOT_ENV=runs/env bash evals/cu-benchmark/session.sh \
  node evals/cu-benchmark/run.mjs terra '.' 4532 clean,mutant runs/matrix
CU_SYSROOT_ENV=runs/env bash evals/cu-benchmark/session.sh \
  node evals/cu-benchmark/run.mjs terra '^A' 6 clean,mutant runs/matrix

# 3. N=36 randomized-timing takeover stress test + 12 controls (96 paired trials)
CU_SYSROOT_ENV=runs/env bash evals/cu-benchmark/session.sh \
  node evals/cu-benchmark/takeover-stress.mjs runs/stress2

# 4. Unmodified Ubuntu 24.04 desktop apps (20 trials)
bash evals/cu-benchmark/real-apps.sh setup
CU_SYSROOT_ENV=runs/env bash evals/cu-benchmark/real-apps.sh runs/realbench

# 5. Collect and independently validate archive
python3 -B evals/cu-benchmark/supplement.py --collect \
  runs/matrix runs/q128 runs/stress2 runs/realbench runs/drain
```
