import json
import unittest
import tempfile
from pathlib import Path
import threading
from types import SimpleNamespace
from http.server import HTTPServer
from smoke import Stub
from unittest.mock import patch

from audit import summarize
import run_osworld_v2_30 as runner


class DeliveryTests(unittest.TestCase):
    def test_benchmark_truth_is_separate_from_score(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            runner.save(root / "config.json", dict(tasks=["001"]))
            for arm, detail in zip(runner.ARMS, [1, {"ground_truth": "FAIL"}, {"score": 1}]):
                base = root / "001" / arm
                base.mkdir(parents=True)
                runner.save(base / "result.json", dict(attempt="abc", official_score=1, official_detail=detail))
            ref = dict(task="001", arm=runner.ARMS[0], attempt="abc", ground_truth="PASS")
            summarize(root, [ref])
            rows = json.loads((root / "outcomes.json").read_text())
            self.assertEqual([r["ground_truth"] for r in rows], ["PASS", "FAIL", None])
            self.assertFalse((root / "blind-audit").exists())
            with self.assertRaises(ValueError):
                summarize(root, [dict(ref, attempt="old")])
            with self.assertRaises(ValueError):
                summarize(root, [dict(ref, arm=runner.ARMS[1])])

    def test_paired_budget(self):
        for arm in runner.ARMS:
            calls = []
            def solve(prompt, turns, phase):
                calls.append((prompt, turns, phase))
                return 4 if phase == "initial" else turns

            record = {"verification": []}
            runner.delivery(arm, "intent", 6, solve,
                            lambda: {"verdict": "FAIL", "feedback": "missing"}, record)
            self.assertEqual(calls[0], ("intent", 6, "initial"))
            self.assertEqual(len(record["verification"]), 2 if arm == runner.ARMS[2] else 0)
            if arm != runner.ARMS[0]:
                self.assertEqual(calls[1][1], 2)
                self.assertEqual("missing" in calls[1][0], arm == runner.ARMS[2])
                self.assertEqual(record["steps_used"], 6)
            else:
                self.assertEqual(len(calls), 1)

    def test_all_arms_audited_before_grading(self):
        with tempfile.TemporaryDirectory() as tmp, HTTPServer(("127.0.0.1", 0), Stub) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            config = dict(image="fake", ram_mb=0, budget=1, record=False, verifier_model="stub",
                          endpoint=f"http://127.0.0.1:{server.server_port}/v1")
            events = []
            task = SimpleNamespace(instruction="calendar")

            def solve(env, prompt, turns, directory, settings):
                events.append(("solve", prompt))
                directory.mkdir()
                (directory / "step.png").write_bytes(b"mock")
                step = dict(action="DONE", response="PRIVATE_SOLVER", screenshot_file="step.png")
                (directory / "traj.jsonl").write_text(json.dumps(step))
                return 1

            def inspect(vm, intent, directory, config):
                events.append(("verify", directory.name))
                return dict(verdict="PASS", feedback="private")

            def grade():
                self.assertTrue((attempt / "pregrade.json").exists())
                audit = json.loads((attempt / "pregrade.json").read_text(encoding="utf8"))
                self.assertEqual(audit["trajectory"]["audit"]["verdict"], "UNKNOWN", audit)
                self.assertNotIn("PRIVATE_SOLVER", (attempt / "trajectory/actions.json").read_text())
                self.assertEqual(audit["verifier"]["verdict"], "PASS")
                events.append(("grade", None))
                return 0.5

            modules = dict(task_loader=SimpleNamespace(load_task_from_file=lambda _: task),
                           harness=SimpleNamespace(setup=lambda *_: SimpleNamespace(evaluate=grade), solve=solve))
            try:
                with patch.dict("sys.modules", modules), patch.object(runner, "QemuV2VM"), patch.object(
                    runner, "isolated_verification", inspect
                ), patch.object(runner, "archive"), patch.object(runner, "capture_snapshot"):
                    for arm in runner.ARMS:
                        events.clear()
                        attempt = Path(tmp) / "001" / arm / "attempt"
                        result = runner.run("001", arm, attempt, config)
                        self.assertEqual(result["official_score"], 0.5, result)
                        self.assertTrue(result["verification_complete"])
                        expected = [("solve", "calendar")]
                        if arm == runner.ARMS[2]:
                            expected.append(("verify", "attempt"))
                        self.assertEqual(events, expected + [("verify", "final-audit"), ("grade", None)])
            finally:
                server.shutdown()

    def test_invalid_results(self):
        config = dict(verifier_model="mock", endpoint="unused")
        with patch("subprocess.run") as call, patch("pathlib.Path.mkdir"):
            for value in ({}, {"verdict": "PASS", "checks": []}, {"verdict": "bogus"}):
                call.return_value.stdout = json.dumps(value)
                self.assertEqual(runner.verify("intent", ".", config, port=15000)["verdict"], "ERROR")
            call.side_effect = TimeoutError()
            self.assertEqual(runner.verify("intent", ".", config, port=15000)["verdict"], "ERROR")

    def test_offline_stdio(self):
        class ArchiveStub(Stub):
            archive = True

        with tempfile.TemporaryDirectory() as tmp, HTTPServer(("127.0.0.1", 0), ArchiveStub) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                (Path(tmp) / "partial.txt").write_text("calendar event", encoding="utf8")
                config = dict(verifier_model="stub", endpoint=f"http://127.0.0.1:{server.server_port}/v1")
                result = runner.verify("calendar", tmp, config, snapshot=".")
                self.assertEqual(result["verdict"], "UNKNOWN", result)
            finally:
                server.shutdown()

    def test_exhaustion_and_pass(self):
        for used, verdict in [(6, "FAIL"), (3, "PASS"), (3, "ERROR")]:
            record = {"verification": []}
            runner.delivery(runner.ARMS[2], "intent", 6, lambda *args: used,
                            lambda: {"verdict": verdict, "feedback": "test"}, record)
            self.assertEqual(record["steps_used"], used)
            self.assertEqual(len(record["verification"]), 1)


if __name__ == "__main__":
    unittest.main()
