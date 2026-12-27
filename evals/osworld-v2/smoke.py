"""One paired guest task, no model provider. Run with the OSWorld WSL Python."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import subprocess
import sys
import threading
import uuid

from run_osworld_v2_30 import ARMS, DATA, HERE


class Stub(BaseHTTPRequestHandler):
    archive = False

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        answer = "DONE"
        if "response_format" in request:
            answer = json.dumps(
                {"checks": [dict(requirement="calendar", verdict="UNKNOWN", steps=[1], evidence="Not visible")]}
                if "Independently audit the completed trajectory" in str(request)
                else {"verdict": "UNKNOWN", "evidence": "Not visible"} if "Independently judge the final state" in str(request)
                else {"probes": [], "conditions": [dict(requirement="Calendar contains defense",source="/archive" if self.archive else "", kind="meaning" if self.archive else "visual",expected="Calendar contains defense")]}
                if "Compile the task" in str(request)
                else {"probes": []} if "independent read-only probes" in str(request)
                else {"verdict": "UNSURE", "quote": ""} if "partial, untrusted" in str(request)
                else {"verdict": "UNSURE", "evidence": "Calendar not visible"}
            )
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({"choices": [{"message": {"content": answer}}]}).encode())


if __name__ == "__main__":
    output = DATA / ("smoke-" + uuid.uuid4().hex)
    print(output, flush=True)
    with HTTPServer(("127.0.0.1", 0), Stub) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        subprocess.run([sys.executable, str(HERE / "run_osworld_v2_30.py"),
                        "--endpoint", f"http://127.0.0.1:{server.server_port}/v1",
                        "--model", "stub", "--out", str(output),
                        "--limit", "1", "--max-steps", "1", "--ram-mb", "2560", "--no-record", "--ablation"], check=True)
        server.shutdown()
    for arm in ARMS:
        record = json.loads((output / "001" / arm / "result.json").read_text(encoding="utf8"))
        assert record["status"] == "graded" and record["steps_used"] == 1
        assert record["pregrade"]["verifier"]["verdict"] == "UNKNOWN", record
        assert record["pregrade"]["passive"]["verdict"] == "UNKNOWN", record
        assert record["pregrade"]["independent"]["verdict"] == "UNKNOWN", record
        assert record["pregrade"]["trajectory"]["audit"]["verdict"] == "UNKNOWN"
        assert record["pregrade"]["trajectory"]["status"] == "RECORDED"
        assert "capture_error" not in record
        assert [v["verdict"] for v in record["verification"]] == (["UNKNOWN"] if arm == ARMS[2] else [])
    print(output)
