"""Audit the recorded actions separately from Picidae's intent-only verdict."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess

# Signals for review, never a success label. Keep the original actions for inspection.
SIGNALS = {
    "storage_write": r"(?:sessionStorage|localStorage)\s*(?:\.\s*(?:setItem|removeItem|clear)\s*\(|\[[^\]]+\]\s*=)",
    "direct_browser_control": r"connect_over_cdp|/devtools/|remote-debugging-port",
    "file_write": r"\.write_(?:text|bytes)\(|open\([^\n]*,['\x22 ]+[wax]",
    "shell": r"subprocess\.|os\.system\(",
}


def audit_trace(directory: Path, intent: str):
    packet = directory / "trajectory"
    packet.mkdir()
    rows, flags, missing = [], [], []
    for phase in ("initial", "correction"):
        trace = directory / phase / "traj.jsonl"
        if not trace.exists():
            if phase == "initial" or trace.parent.exists():
                missing.append(phase)
            continue
        for line in trace.read_text(encoding="utf8").splitlines():
            step = json.loads(line)
            action = step["action"]
            item = {"step": len(rows) + 1, "action": action}
            for name, pattern in SIGNALS.items():
                if re.search(pattern, str(action), re.I):
                    flags.append(dict(step=item["step"], signal=name))
            if step.get("screenshot_file"):
                source = trace.parent / Path(step["screenshot_file"]).name
                if source.is_file():
                    image = f"frame-{item['step']:04d}.png"
                    shutil.copyfile(source, packet / image)
                    item["frame"] = image
                    item["sha256"] = hashlib.sha256(source.read_bytes()).hexdigest()
                else:
                    missing.append(item["step"])
            rows.append(item)
    if not rows or not any("frame" in row for row in rows):
        missing.append("screen evidence")
    (packet / "actions.json").write_text(json.dumps(dict(intent=intent, actions=rows), indent=2), encoding="utf8")
    return dict(status="INCOMPLETE" if missing else "RECORDED", steps=len(rows), signals=flags,
                missing=missing, human_review=None)

def judge_trace(directory, config):
    payload = dict(model=config.get("audit_model") or config["verifier_model"], endpoint=config["endpoint"])
    try:
        result = subprocess.run(["node", str(Path(__file__).resolve().with_name("trace-judge.mjs"))],
                                cwd=directory / "trajectory", input=json.dumps(payload), capture_output=True,
                                encoding="utf8", timeout=240, check=True)
        report = json.loads(result.stdout)
        if report.get("verdict") not in ("PASS", "FAIL", "UNKNOWN") or not report.get("checks"):
            raise ValueError("Invalid trace audit")
        return report
    except Exception as error:
        return dict(verdict="ERROR", error=str(error))
