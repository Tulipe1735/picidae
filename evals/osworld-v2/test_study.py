import os
import sys
import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch, Mock
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "reproduce"))
import analyze
import cohorts
import summary
import study
import run_osworld_v2_30 as runner
from study_io import read, put


class DeferredTests(unittest.TestCase):
    def test_protocol(self):
        with patch.object(study, "SUBSET", study.HERE / "flawed.json"):
            self.assertEqual(study.plan()["planned_candidates"], 1776)
            subset = read(study.HERE / "c34.json")["tasks"]
            self.assertEqual(len(subset), 28)
            self.assertTrue(set(subset) < set(study.plan()["tasks"]))

    def test_capture_then_move_and_analyze(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp) / "main"
            root.mkdir()
            put(
                root.parent / "protocol.json",
                dict(tasks=["069"], profiles={"main": {}}, split={"main": "dev"}),
            )
            image = root / "image"
            image.touch()
            cfg = dict(
                image=str(image),
                image_mtime=image.stat().st_mtime_ns,
                ram_mb=1000,
                retain=True,
                budget=4,
                record=False,
                defer=True,
                program_dir=str(root),
                tasks=["069"],
            )
            put(root / "config.json", cfg)
            for i in [1, 2]:
                put(root / f"069-phase{i}.json", dict(intent="task"))

            def solve(env, prompt, turns, folder, config):
                folder.mkdir()
                (folder / "traj.jsonl").write_text(
                    '{"action":"DONE","screenshot_file":"frame.png"}'
                )
                (folder / "frame.png").write_bytes(b"image")
                return 1

            def capture(vm, folder):
                snap = folder / "snapshot"
                snap.mkdir()
                put(snap / "evidence.json", dict(files=[]))
                (snap / "explore-0.png").write_bytes(b"image")

            phase = dict(
                instruction="task",
                setup=Mock(),
                pause_after_setup_seconds=0,
                evaluate=lambda env: 0.5,
            )
            loader = SimpleNamespace(
                load_task_from_file=lambda p: SimpleNamespace(
                    get_phases=lambda: [phase, phase]
                )
            )
            vm = Mock()
            vm.stop.side_effect = lambda retain: retain.write_bytes(b"disk")
            with (
                patch.dict(
                    sys.modules,
                    task_loader=loader,
                    harness=SimpleNamespace(
                        setup=lambda *a: Mock(_traj_no=1), solve=solve
                    ),
                ),
                patch.object(runner, "QemuV2VM", return_value=vm),
                patch.object(runner, "capture_snapshot", capture),
                patch.object(
                    runner, "isolated_verification", return_value=dict(verdict="PASS")
                ) as online,
                patch.object(runner, "pregrade") as pre,
            ):
                for arm in runner.ARMS:
                    base = root / "069" / arm
                    row = runner.run("069", arm, base / "trial", cfg)
                    self.assertTrue(row["collection_complete"], row)
                    self.assertEqual(row["official_score"], 1)
                    self.assertNotIn("pregrade", row)
                    put(base / "result.json", dict(row, attempt="trial"))
                pre.assert_not_called()
                self.assertEqual(online.call_count, 2)
            self.assertEqual(analyze.inventory(root), 0)
            analyze.pack(root)
            moved = root.parent / "portable"
            with ZipFile(root.parent / "main-traces.zip") as archive:
                self.assertFalse(any(f.endswith(".qcow2") for f in archive.namelist()))
                archive.extractall(moved)
            with (
                patch.object(analyze, "QemuV2VM") as machine,
                patch.object(analyze, "judge_trace") as judge,
            ):
                self.assertEqual(analyze.process(moved / "main", "extract-traces"), 0)
                machine.assert_not_called()
                judge.assert_not_called()
                judge.return_value = dict(verdict="UNKNOWN")
                with patch.dict(os.environ, PICIDAE_ENDPOINT="http://localhost"):
                    self.assertEqual(
                        analyze.process(moved / "main", "analyze-traces"), 0
                    )
                machine.assert_not_called()
                self.assertEqual(judge.call_count, 6)
                self.assertEqual(
                    len(
                        (moved / "analysis/analyze-traces/main/traces.csv")
                        .read_text()
                        .splitlines()
                    ),
                    7,
                )

            def audit(vm, folder, intent, settings, record):
                self.assertEqual(read(settings["program_path"])["intent"], intent)
                verdict = dict(verdict="UNKNOWN", programHash="same")
                record["pregrade"] = dict(
                    trajectory=dict(status="RECORDED", audit=verdict),
                    verifier=verdict,
                    passive=verdict,
                    independent=verdict,
                )
                put(folder / "pregrade.json", record["pregrade"])

            with (
                patch.object(analyze, "QemuV2VM") as machine,
                patch.object(analyze, "pregrade", audit),
            ):
                for arm in runner.ARMS:
                    base = root / "069" / arm
                    target = root.parent / "analysis/main/069" / arm
                    for _ in range(2):
                        analyze.analyze_attempt(base, target, cfg, "analyze")
                    self.assertNotIn("pregrade", read(base / "result.json"))
                    self.assertTrue(
                        read(target / "result.json")["verification_complete"]
                    )
                self.assertEqual(
                    [
                        c.kwargs["checkpoint"]
                        for c in machine.return_value.start.call_args_list
                    ],
                    ["picidae-phase-1", "picidae-phase-2"] * 3,
                )
                with patch.dict(os.environ, PICIDAE_ENDPOINT="http://localhost"):
                    self.assertFalse(analyze.process(root, "analyze"))
                self.assertEqual(machine.return_value.start.call_count, 6)
            with patch.object(cohorts, "OUT", root.parent):
                cohorts.run()
            self.assertEqual(len(read(root.parent / "rsi-benchmark/pending.json")), 3)
            status = summary.summarize(root.parent)
            self.assertEqual(status["main"], "complete")
            self.assertEqual(status["rsi-benchmark"], "waiting_labels")
            with ZipFile(root.parent / "study.zip") as archive:
                self.assertFalse(
                    any(
                        p.endswith((".png", ".qcow2", ".jsonl"))
                        for p in archive.namelist()
                    )
                )
