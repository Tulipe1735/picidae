# OSWorld 2.1 paired evaluation

Run under Ubuntu WSL with KVM, QEMU, Node 22.18+ and the OSWorld Python environment. This adapter was tested with OSWorld-V2 revision `3d778a3c9a34a079316f70df023b166700445792` in `runs/osworld-v2/OSWorld-V2`. The base disk is `~/osworld-v2-vm/osworld-v2-ubuntu-x86.qcow2`. Set `OSWORLD_FILE_BASE_URL` to override the local asset directory `~/osworld-v2-assets`.

## No model quota

Run from the repository root.

```sh
PY="$HOME/.venvs/osworld-v2/bin/python"
bash evals/osworld-v2/build-worker.sh
"$PY" evals/osworld-v2/active_smoke.py
"$PY" evals/osworld-v2/session_smoke.py
"$PY" -m unittest discover -s evals/osworld-v2
node --test test/osworld.test.mjs
"$PY" evals/osworld-v2/legacy.py
"$PY" evals/osworld-v2/smoke.py
```

The paired smoke test boots three overlays for 001. A local HTTP stub immediately submits DONE and reports insufficient evidence. It exercises the real harness, MCP and grader. It cannot demonstrate solver quality or the effect of feedback. Unit tests cover a second delivery within budget.

## Three verification stages

1. The observation adapter saves the original guest screenshot, X11 window inventory and selected file contents. The task conditions are derived from intent alone.
2. For live delivery the runner saves a private QEMU snapshot and installs the statically linked Linux Rust worker inside it. It launches MCP with --vm-active. The saved program selects up to three probes. The executor validates bindings against observed windows, files and permitted app URLs. Desktop file viewers run inside Ubuntu, and the Rust X11 worker reads AT-SPI and dispatches a limited set of semantic actions. No pixel fallback is enabled. A temporary focus guard keeps the worker in background mode. For Web, ego-browser opens an isolated headless Task Space, optionally clicks a navigation label and reloads. The report includes separate open, details and reload observations. A fresh profile cannot attest to a solver browser's cookies or prior local storage.
3. The existing Oracle evaluates each condition with the original screenshot and the interaction evidence. The report and interactions.json retain references to the images. A missing backend or failed action returns ERROR. The scheduler restores the VM before correction or grading, including on verification failure. Failure to restore invalidates the attempt. QEMU snapshots do not undo external service side effects.

Run active_smoke.py for a quota-free GTK and Web test. It checks that the fixture model receives both executors' observations and all five screenshots. The temporary Web detail disappears on reload, so the expected fixture verdict is FAIL. This tests evidence delivery, not model accuracy.

On WSL the ego adapter uses Windows node.exe, a disposable ego lite profile and its matching ego-browser.exe. It does not control Windows input or reuse open tabs. The page is served under a synthetic origin. Only same-origin GET requests are relayed back to the application through the guest. Currently this supports HTTP loopback URLs with explicit nonprivileged ports from task intent, excluding VM service ports. Session-sensitive tasks use the separate guest-tab adapter described below. External origins remain unsupported. Standalone MCP defaults to state inspection only. Only enable --vm-active on disposable VM state with rollback and the guest worker installed. Offline packets never launch active executors.

## Reusable task programs and session state

The first compilation sees intent and the evidence schema. The MCP server stores a typed program under the intent digest. Each job keeps program.json, facts.json, the report and the supporting captures. Pass --vm-program with an existing file inside the MCP root to replay an immutable revision. Pin an entire experiment with --program-dir pointing to a directory of 001.json, 002.json and so on. A mismatched intent fails closed. The default final verifier shares the first compiled R0 across the three arms for each task. Online feedback runs in a separate workspace.

The guest-tab probe is for a single matching local HTTP application in the checkpointed VM. The runner binds the guest Chrome debugging port at startup. Use resource current or an exact URL and an optional target such as sessionStorage:proposalForms. The original tab retains its cookies and storage. Missing or ambiguous matches never fall back to an empty profile. Session smoke uses a synthetic application, a saved program and a disabled model endpoint. It checks that two independent reloads each advance the counter from one to two.

The following offline command reads an existing facts file and does not call a model. Missing inputs and visual or semantic conditions that require a judge remain unresolved.

```sh
node evals/osworld-v2/program.mjs replay R0.json facts.json
```

To build a development set without inference, have blind reviewers record their name, evidence and per-requirement labels in each exported audit.json. Use the program's requirement names (for example, `"labels": {"size":"FAIL","width":"PASS"}`). Give reviewers the task requirements without predictions or grader results. In the experiment root, create selection.json with the task and preassigned packet splits, for example `{"task":"001","splits":{"0123456789abcdef0123456789abcdef":"dev"}}`.

```sh
node evals/osworld-v2/program.mjs collect R0.json ROOT/selection.json dev.json
```

The collector skips holdout packets before reading their labels. It checks the exported attempt and program hash, replays the archived facts and counts false accepts, false rejects, correct controls and unresolved labels. Only reproducible deterministic judgments with decisive human labels enter dev.json. Older packets lacking an attempt ID need a verified link to the original attempt before use. No revision is deployed automatically.

Compilation and revision use PICIDAE_MODEL and optionally PICIDAE_ENDPOINT and incur model usage.

```sh
node evals/osworld-v2/program.mjs compile intent.json R0.json
node evals/osworld-v2/program.mjs revise R0.json dev.json R1.json
node evals/osworld-v2/program.mjs revise R1.json dev.json R2.json
```

intent.json holds a single intent string under the intent key. dev.json is an array of records like the example below. Include correct controls alongside errors. Keep holdout states in a separate directory. The split tag is checked, but dataset provenance remains the experimenter's responsibility.

```json
[{"split":"dev","facts":{"files":{"promo.gif":{"bytes":1048576}}},"labels":{"size":"FAIL"}}]
```

Labels refer to exact requirement strings. A revision must reduce errors on the supplied cases without regressing on previously correct labels. Changing the probes requires new capture and is rejected during facts-only revision. Each revision carries the parent digest and hashes of the development cases. Source programs are never overwritten.

## Paired run with model calls

The following command consumes model quota. The local gateway must accept OpenAI-compatible chat completions, including images. Use a new output directory for a new experiment.

```sh
D=runs/osworld-v2
"$PY" evals/osworld-v2/run_osworld_v2_30.py --subset "$D/helium-archive/online-unblocked.json" \
  --out "$D/paired-helium-v1" --model antigravity/gemini-helium --reasoning high \
  --max-steps 60 --no-record --resume
"$PY" evals/osworld-v2/audit.py "$D/paired-helium-v1"
```

* The primary budget counts official PromptAgent turns, including corrections. OSWorld can execute several actions per turn. All three arms start with the same ceiling and fresh overlays from one base image. Checkpoint grading is off. The official harness includes a 60-second settle time per episode. Only single-phase tasks are supported.
* B0 stops at delivery. B1 gets one fresh self-check episode in the same VM. Picidae checks delivery via MCP and offers one correction episode after FAIL or UNKNOWN. Corrections get only remaining turns. A second Picidae call records the corrected state. No correction runs after budget exhaustion. The verifier uses its own inference calls outside the solver allowance. ERROR remains visible even when grading succeeds.
* The MCP tool `picidae_verify_task_result` accepts only intent and a session ID bound at server startup with `--vm-session` and either `--vm-port` or `--vm-snapshot`. Guest probes read X11 windows, the screenshot, desktop file metadata, selected text excerpts and the Evolution calendar. They cannot drive Windows. The verifier does not inspect solver messages, trajectories, setup code or the grader. The screenshot may still contain user-visible terminal text. The inspection is bounded and can miss content in other directories or inactive application views.
* Each arm finishes solver work before the common pregrade phase. The independent trajectory auditor sees ordered actions and up to six sampled frames. It cites numbered steps. The separate result verifier receives intent and environment observations only. Neither final report goes back to any solver. Set --audit-model to choose a separate trajectory judge. The default is the verifier model in a new process. Both results and their timing are in pregrade.json before official evaluation. Automated opinions remain separate from human labels. The human packet includes the full ordered action log and all available step images without the solver explanations.
* Capture precedes official grading. Each attempt keeps trajectory files and a snapshot. Direct desktop files and the calendar share a 64 MiB archive allowance. Check files.json and capture_error for omissions. For human review share only blind-audit. Enter PASS, FAIL or UNKNOWN plus reviewer and evidence in each audit.json. Run audit.py again to join those labels with official scores and verifier outcomes in outcomes.json. Missing labels stay null. Keep audit-map.json private.
* Resume preserves completed records. An error in verification requires investigation even if the official score is available. Keep failed and incomplete pairs in the denominator report. A fresh online retry needs a new paired output directory.

## Legacy Helium evidence

The inventory leaves original records and videos in place. Keep private-index.json private. It contains trace paths, hashes and original scores. Blinded packets under helium-archive/blind contain only intent and extracted readbacks. The six 001 and 045 readbacks are incomplete. They cannot establish overall success. Original logs and videos contain solver history and must stay out of the judge input.

To restore a full observation, place evidence.json and explore-0.png in the corresponding blind packet and rerun legacy.py. Use the same packet for each independent judge. Passing --model to legacy.py invokes the Picidae MCP judge without running a solver. Partial packets use the text oracle with verbatim citations. No legacy arm counts as online Picidae feedback.

The full online list contains eight tasks. The local WineHQ version check failed during official setup of 047. Keep that task in the manifest and retry the entire triple separately once setup is restored. The seven-task subset excludes this known blocker. Only 001 was tested end to end with a stub. The legacy B0 run of 034 reported a disconnected connection.
