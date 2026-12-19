# P0 replication

[Protocol](protocol.md) · [Manifest](cases.json) · [Results](../../results/p0/README.md)

## Audit without generating code

Run from the repository root with Node 24 after `npm ci --ignore-scripts`. The analysis only reads the saved observations and plans. It does not evaluate model-written JavaScript.

```sh
node evals/p0/analyze.mjs
node --test test/p0-holdout.test.mjs
```

## Collect another sample

Use a fresh working copy with an empty results/p0 directory and no cached runs. Keep the published outputs separately. The generator resumes matching frozen files and never overwrites a plan. Replay outputs use exclusive creation. Git and Chrome are required. Set CHROME to the absolute browser executable. Node 24.22.3 and Chrome 159.0.8154.59 on Windows were used for witnesses and historical replay.

1. Run `node evals/p0/prepare.mjs`. This fetches two revisions per repo into runs/p0, verifies first-parent relationships and extracts tracked static assets. No upstream install or build scripts run. The HTML uses normal browser JavaScript in fresh contexts, with network requests intercepted by the static site controller.
2. Run `node evals/p0/witness.mjs` before generation. Check accepted and excluded projects. The observer reads the specified display or alert separately from the plan oracle. The first pilot did not separate dec1 or dec8, so we changed the witness to inspect the second operand before evaluation and the leading decimal respectively. The height for div0 was increased above its CSS visibility threshold. No model results were used to select cases.
3. Install `npm install --prefix runs/p0 --ignore-scripts node-llama-cpp@3.22.4` including the matching platform Vulkan binary. Place [Qwen3-4B-Q4_K_M.gguf](https://modelscope.cn/models/Qwen/Qwen3-4B-GGUF/files) under runs/p0/model.gguf. The runner verifies the SHA-256 before loading. Run `node evals/p0/generate.mjs` on a Vulkan-capable machine. One greedy sample per decision, 10,240-token context, 900 output tokens, seed 42, at most three attempts for invalid decisions. Each attempt resets the context. See individual plan traces for retries and estimated tokens. Driver and inference builds may affect results. The original generator fingerprint includes the Windows final CRLF on generate.mjs and protocol.md. Start new generations in a fresh directory after Git line-ending normalization.
4. Inspect all B1 code before executing it. `node evals/p0/history.mjs` executes generated JavaScript with Node privileges and refuses any set of plans outside the reviewed digest. Review new code in an isolated environment before approving a new digest. This step is unnecessary for the published analysis.
5. For the cross, use Linux with Xvfb, Openbox, xdotool, Liberation fonts, Chrome for Testing 143.0.7499.40 and Node 24.12.0. Run `bash evals/p0/display.sh --pilot` to check focus, coordinate conversion and typing, then `bash evals/p0/display.sh`. Use a dedicated virtual display only. The published run used three separate displays in WSL, one per P0_IDS batch below. Each batch advances the same seeded order before filtering by ID. The optional P0_XBIN branch is for a local Xvfb installation with proot, sh and xkbcomp in the same directory.

```sh
for ids in dec0,dec3,dec8 dec1,dec6,dec10 dec2,dec4,div0; do
  P0_IDS="$ids" bash evals/p0/display.sh &
done
wait
node evals/p0/analyze.mjs
```

Each desktop trial first verifies that a separate foreground text area receives abc, then clears it. Each dispatched step is followed by a 55 ms delay, a foreground check, optional global xyz typing with 25 ms delay, and a second check before focus restoration. Affected runs count either sampled loss or a blur event. The extra initial calibration, focus restoration and browser isolation are shared by all routes. This is a scheduled probe, not continuous typing. The semantic arm calls the production performStep path. The directed geometry arm uses Playwright page.mouse in Chromium. No desktop accessibility routing, VLM or takeover guard is tested here.
