import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, Mock

import requests
from run_osworld_v2_30 import ARMS, delivery, save, QemuV2VM

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/"reproduce"))
from report import report


class HandoffTests(unittest.TestCase):
    def test_verdict_only(self):
        prompts = []
        def solve(prompt, budget, phase):
            prompts.append(prompt)
            return 1
        delivery(ARMS[2], "task", 2, solve, lambda: {"verdict":"FAIL","feedback":"SECRET"},
                 {"verification":[]}, "verdict")
        self.assertIn("FAIL", prompts[1])
        self.assertNotIn("SECRET", prompts[1])

    def test_transient_timeout_during_restore(self):
        vm = QemuV2VM(Path("unused"))
        vm.proc = Mock()
        vm.proc.poll.return_value = None
        with patch("guest.time.sleep"), patch.object(vm.session,"get",side_effect=[
                requests.ReadTimeout(), Mock(status_code=200,content=b"\x89PNG")]) as get:
            vm.wait_ready(1)
            self.assertEqual(get.call_count,2)

    def test_report_rejects_incomplete_and_never_exports_evidence(self):
        with tempfile.TemporaryDirectory() as tmp, patch("builtins.print"):
            root = Path(tmp)
            save(root/"config.json",dict(tasks=["001"], budget=3, endpoint="PRIVATE"))
            self.assertEqual(len(report(root)),3)
            for arm in ARMS:
                base = root/"001"/arm
                folder = base/"abc"
                (folder/"snapshot").mkdir(parents=True)
                for name in ("pregrade.json","snapshot/evidence.json","snapshot/explore-0.png"):
                    (folder/name).write_text("PRIVATE")
                data = dict(task_id="001", arm=arm,attempt="abc", status="graded",verification_complete=True,
                            steps_used=1, official_score=1,official_detail={"ground_truth":"FAIL"},
                            pregrade={"verifier":{"verdict":"PASS"},"trajectory":{"audit":{"verdict":"UNKNOWN"}}})
                save(base/"result.json",data)
                save(folder/"result.json",data)
            self.assertFalse(report(root))
            import csv
            rows = list(csv.DictReader((root/"metrics.csv").read_text().splitlines()))
            self.assertEqual(float(rows[0]["false_pass_rate"]),1)
            self.assertEqual(rows[1]["accuracy_decided"],"")
            for filename in ("manifest.json","metrics.csv","answers.csv"):
                self.assertNotIn("PRIVATE",(root/filename).read_text())
            self.assertFalse(json.loads((root/"manifest.json").read_text())["incomplete"])
