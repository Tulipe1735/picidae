# Picidae × CUA-SWE Web

This adapter runs a **single Web task** through the public Responses extension.
The official agent executes every shell command and protected browser action.
The controller on the host sends only launcher screenshots to the planner and
judge. A separate coding call receives the issue, selected source files from
the official shell, failure feedback and the final screenshot. The current
driver supports click/key traces and one literal source replacement per round.
It uses the same TypeScript `startVerification` state machine as MCP, with
an injected replay runner for the protected launcher. It does not expose CDP,
DOM, network traces, grading controls or official scores to the model.

## Environment

Use a dedicated Linux checkout of the official release. Run the stock
`scripts/check_release.py` before evaluation. On releases where
`ProviderClient` has no `code_only` attribute, apply `provider.patch` from
this directory with `git apply` in the dedicated checkout. This only passes
the selected condition to the public client. Leave the frozen harness,
dataset, audit and verifiers untouched. The runner hashes the extension.

Follow the release's Linux environment instructions (including Chromium,
bubblewrap, strace with PID namespace decoding and Node 22.22.2+). Also
install Python Xlib, Pillow and ffmpeg. Use a private X display matching
the task viewport for recording. It should contain no other applications.
The recorder mirrors the latest approved screenshot in real time. The
official browser is headless, so there are no intermediate animation frames
between observations. The output contains no audio, captions or overlays.

The supplied model transport uses WSL with an authenticated Windows Codex
CLI and a Windows-accessible artifacts directory. Set `PICIDAE_CODEX` to
the executable's WSL path, `PICIDAE_NODE` to the Linux Node executable and
`PICIDAE_DISPLAY` to the dedicated X display. Install Picidae dependencies
first. Run from the project root with new output directories.

```bash
export CUA_SWE_EVALUATION_ROOT="$HOME/cua-results"
mkdir -p "$CUA_SWE_EVALUATION_ROOT"
python evals/cua-swe/adapter.py \
  --root "$HOME/cua-swe" \
  --task v3.react-datepicker-mask-clear-blur.001 \
  --source src/DatePickerField.jsx --source src/index.jsx \
  --output "$CUA_SWE_EVALUATION_ROOT/date-01" \
  --artifacts "$PWD/runs/date-01" --rounds 3 --tokens 200000
```

The source shortlist is supplied by the operator. Treat this as a targeted
integration trial, not a blind full-suite result. The first reproduction
must fail before editing. Each rebuild gets one replay of the fixed trace.
`budget.json` tracks tool turns, GUI commands (including startup), builds,
elapsed seconds and uncached input plus output across all model roles.
Model usage is available only after a call, so a call crossing the token
limit is rejected before executing its output. The official wrapper
independently enforces the wall timeout and audits observed counts. Its
`runner/canonical-web-results.json` and trial protocol determine the score.
Never feed grading artifacts back into the repair loop.
