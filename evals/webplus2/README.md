# Visible Web replay second extension

[Protocol](protocol.md) · [Pinned project pairs](cases.json) · [Results](../../results/webplus2/README.md)

This cohort adds three independent public repositories to the visible Web holdout, requested as one React and two Vue projects. Each project uses one real first-parent empty-submission validation fix with a click-only trigger and a visible message:

- `bradtraversy/vue-expense-tracker` — Vue 3 + Vite; empty transaction form shows a toast instead of reloading silently.
- `Abdullah-Alharbi-Archived-Projects/employees-app-vue` — Vue 2 + Vue CLI; empty employee form shows a required-fields message.
- `Cheeh1/zuri-first-task` — React 18 + Vite + React Router; empty contact form shows field errors.

This block is separate from the nine original projects and from the first three-project Web extension. Never pool the blocks into one primary sample. All visible crosses use Chrome for Testing **143.0.7499.40** and the same isolated X11 display protocol as the original cross.

## Audit

```sh
node evals/webplus2/analyze.mjs
node --test test/webplus2.test.mjs
```

`results/webplus2/summary.json` also records an exploratory union with the first three-project extension (six projects total), without changing either block's frozen records.

## Collection

Install Node 24 dependencies, `node-llama-cpp@3.22.4` with matching native binary, and place the same Qwen3-4B Q4_K_M weights at `runs/webplus/ms.gguf` with SHA-256 `7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5`. Install Xvfb, Openbox, xdotool, Liberation fonts and use Chrome for Testing 143.

```sh
mkdir -p runs/webplus2 results/webplus2
node evals/webplus2/prepare.mjs
CHROME=/path/to/chrome-for-testing-143 node evals/webplus2/witness.mjs
node evals/webplus2/generate.mjs
export CHROME=/path/to/chrome-for-testing-143
bash evals/p0/display.sh --webplus2
node evals/webplus2/analyze.mjs --write
```

Preparation fetches two commits per repository, checks first-parent adjacency, and builds both parent and fixed worktrees from their locked dependencies (`vite build` or legacy OpenSSL `vue-cli-service build`). No generation arm receives the fixed tree.
