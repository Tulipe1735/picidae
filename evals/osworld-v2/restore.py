"""Recheck a private retained snapshot on a disposable copy, without solving again."""
import argparse
import json
import uuid
from pathlib import Path

from run_osworld_v2_30 import QemuV2VM, isolated_verification, save

parser = argparse.ArgumentParser()
parser.add_argument("attempt", type=Path)
parser.add_argument("--program", type=Path)
args = parser.parse_args()
attempt = args.attempt.resolve()
record = json.loads((attempt/"result.json").read_text())
config = json.loads((attempt.parents[2]/"config.json").read_text())
config["program"] = args.program or (attempt/"final-audit/verifier/pinned.json")
if not config["program"].exists() and not args.program:
    config["program"] = attempt/"R0.json"
if not config["program"].exists() and not args.program:
    config["program"] = attempt.parents[1]/(f"R0-phase{record['last_phase']}.json" if record.get("last_phase") else "R0.json")
if not config["program"].is_file():
    parser.error("Missing pinned program")
image = Path(config["image"])
if image.stat().st_mtime_ns != config["image_mtime"]:
    parser.error("Original base disk changed")
out = attempt/("recheck-"+uuid.uuid4().hex)
vm = QemuV2VM(image, config["ram_mb"])
try:
    vm.start(restore=attempt/"final.qcow2", checkpoint=record.get("checkpoint","picidae-final"))
    result = isolated_verification(vm, record["intent"], out, config)
    out.mkdir(exist_ok=True)
    save(out/"result.json", result)
    print(out, result["verdict"])
    raise SystemExit(int(result["verdict"] == "ERROR"))
finally:
    vm.stop()
