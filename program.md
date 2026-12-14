# Verification policy search protocol

This is a protocol for an experiment runner, not a running service.

1. Start from a clean branch. Restrict candidate edits to policy.py. Never use case names, identifiers, filesystem access or network I/O to infer outcomes.
2. Freeze the evaluation harness, costs, mandatory checks, labels and time split. Hold back final test data outside the optimizer workspace. The bundled fixture is a smoke test only.
3. Run python3 -m unittest -v. On a separate development replay, compare python3 evaluate.py --mode greedy --data DEV.json to the frozen baseline. Run untrusted candidates in isolation with a timeout. Count model inference, startup and interactive execution costs.
4. Reject any candidate omitting mandatory checks, producing infeasible plans or falling below the predeclared recall floor. Among feasible candidates minimize total cost. Record PR-level recall, misses by severity, p95 latency, model and CU calls, commit and seed.
5. Recheck promising changes across seeds before retaining them. Evaluate the final policy once on held-out projects and future PRs. Keep normal CI running in shadow experiments. Never weaken an oracle or merge a change automatically.
