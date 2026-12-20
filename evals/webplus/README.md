# Visible Web replay extension

[Protocol](protocol.md) · [Pinned project pairs](cases.json) · [Results](../../results/webplus/README.md)

The three projects are shared by the P0 and P3 D arms. Each protocol now covers nine original and three additional projects. This is 21 distinct defect repositories overall. The two applications with task lists independently fix empty submission. The third fixes checkout with an empty basket. We selected public repositories for reproducible behavior, without a popularity threshold. The extension changes the application domain and build requirements. It still involves one click per task. The cart opens directly at /cart, so this does not exercise a navigation sequence. The cart catalog is stubbed to an empty array, React 18 UMD files are served locally, and third-party font and icon resources return empty responses.

## Audit

Run from the project root with Node 24 and dependencies installed. No browser or model is needed for the saved records.

```sh
node evals/webplus/analyze.mjs
node --test test/webplus.test.mjs test/p0-holdout.test.mjs test/e2-sol.test.mjs
```

The audit matches hashes of plans with replay files, requires both sides per executable cell and recomputes verdicts from recorded check statuses. It reports independent witness agreement separately from strict detection. Blocked generations contribute zero to all successes. Each paired table compares directed page.mouse clicks against the named route on the same projects. A tie with no discordant projects yields p = 1.

## Collection

Use a fresh copy with the archived results/p0 plans intact and an empty results/webplus directory. Set CHROME to the absolute Chrome executable. Install Xvfb, xdotool, Openbox and xkbcomp. Use an isolated environment for third-party code. Preparation checks the first parent before building the pinned Vite application and transpiles the JSX task list with its locked esbuild dependency. Neither generation arm receives the fixed tree. The P0 template uses a supplied static entry path and the cart route component. P3 searches tracked parent files via the production generator and uses the prompt examples from revision 7cf0ffa. CPU inference replaces Vulkan. The first CPU process was stopped for memory pressure before any complete plan pair was saved. Both initial responses for the first project were unchanged after restarting with smaller batches.

```sh
mkdir -p results/webplus runs/webplus
node evals/webplus/prepare.mjs
CHROME=/path/to/chrome-stable-157 node evals/webplus/witness.mjs
npm install --prefix runs/webplus --ignore-scripts node-llama-cpp@3.22.4
curl -fL https://modelscope.cn/models/Qwen/Qwen3-4B-GGUF/resolve/master/Qwen3-4B-Q4_K_M.gguf -o runs/webplus/ms.gguf
node evals/webplus/generate.mjs
node evals/p0/prepare.mjs
export CHROME=/path/to/chrome-for-testing-143
bash evals/p0/display.sh --webplus
bash evals/p0/display.sh --locator-control
```

The generator verifies the model digest. The original P0 control additionally replays the nine frozen D plans on visible Chrome using the same locator resolution and two click methods. Only the extension includes a fresh global arm. Each run uses a separate foreground browser with scheduled input, as in [P0](../p0/README.md). These are Playwright browser tests. The original headless ego-browser session check remains separate.

## Browser build sensitivity

The primary run uses Chrome for Testing 143.0.7499.40, as in the original cross. The witness pass used Chrome stable 157.0.8103.78. A calibration run with that build lost focus even for page.mouse. We therefore added a post-hoc repeat of both crosses on stable 157. For the second build set CHROME to its executable, then run the following.

```sh
mkdir -p results/webplus/chrome157
bash evals/p0/display.sh --webplus --chrome157
bash evals/p0/display.sh --locator-control --chrome157
node evals/webplus/analyze.mjs > results/webplus/summary.json
```

Run analysis after collecting both builds. The post-hoc pilot command `bash evals/p0/display.sh --pilot` uses the dec2 fixed build. The no-click condition resolves the same buttons, checks geometry and sends the same foreground probe without dispatching target clicks. Its assertion failure is expected. Pilot runs do not contribute projects. These comparisons vary browser distribution and version together, so they cannot identify the responsible change.
