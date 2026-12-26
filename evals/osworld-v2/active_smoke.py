"""Quota-free end-to-end test of OSWorld, the MCP transport, both executors and rollback."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import threading
import time
import uuid

from guest import QemuV2VM
from run_osworld_v2_30 import DATA, isolated_verification, save

GTK = """
import gi
gi.require_version("Gtk","3.0")
from gi.repository import Gtk
w = Gtk.Window(title="Result inspector")
box = Gtk.Box()
label = Gtk.Label(label="Summary")
button = Gtk.Button(label="Details")
button.connect("clicked", lambda _: label.set_text("Invoice 42"))
box.add(label)
box.add(button)
w.add(box)
w.show_all()
Gtk.main()
"""
PAGE = """<body><button onclick="document.querySelector('div').innerText='Temporary details'">
Details</button><div>Persisted value</div></body>"""


class FixtureModel(BaseHTTPRequestHandler):
    def do_POST(self):
        data = self.rfile.read(int(self.headers["Content-Length"])).decode()
        if "Compile the task" in data:
            answer = {"conditions": [dict(kind="visual", source="", requirement="Visible details", expected="Details survive reload")], "probes": [
                dict(backend="rust-atspi", resource="Result inspector", target="Details"),
                dict(backend="ego", resource="http://localhost:4000/", target="Details"),
            ]}
        else:
            received = all(s in data for s in ("Invoice 42", "Temporary details", "Persisted value"))
            answer = dict(verdict="FAIL" if received and data.count("data:image/png") == 5 else "UNSURE",
                          evidence="Temporary details disappeared after reload")
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({"choices": [{"message": {"content": json.dumps(answer)}}]}).encode())


def execute(vm, script, *args):
    response = vm.session.post(vm.server_url + "/execute", timeout=30, json={
        "command": ["bash", "-c", script, "_", *args], "shell": False})
    response.raise_for_status()
    result = response.json()
    assert result["returncode"] == 0, result
    return result["output"]


if __name__ == "__main__":
    root = DATA / ("active-smoke-" + uuid.uuid4().hex)
    root.mkdir()
    vm = QemuV2VM(Path.home() / "osworld-v2-vm/osworld-v2-ubuntu-x86.qcow2", 3584)
    try:
        vm.start()
        time.sleep(3)
        execute(vm, """
            export DISPLAY=:0 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus
            /usr/bin/python3 -c "$1" >/tmp/demo.log 2>&1 &
            mkdir /tmp/site
            echo "$2" >/tmp/site/index.html
            python3 -m http.server 4000 --directory /tmp/site >/tmp/site.log 2>&1 &
            sleep 2
        """, GTK, PAGE)
        with HTTPServer(("127.0.0.1", 0), FixtureModel) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            config = dict(endpoint=f"http://127.0.0.1:{server.server_port}/v1", verifier_model="stub",
                          worker=Path.home() / ".cache/picidae-guest/x86_64-unknown-linux-gnu/release/picidae-native")
            result = isolated_verification(vm, "Inspect http://localhost:4000/ and Result inspector", root, config)
            server.shutdown()
        save(root / "result.json", result)
        print(root, flush=True)
        assert result["verdict"] == "FAIL", result
        desktop, web = result["interactions"]
        assert desktop["observations"]["before"]["text"] == "Summary"
        assert desktop["observations"]["after"]["text"] == "Invoice 42"
        phases = web["observations"]["frames"]
        assert "Temporary details" in phases[1]["text"]
        assert phases[0]["text"] == phases[2]["text"] != phases[1]["text"]
        execute(vm, "test ! -e /tmp/picidae-native")
        print("Verified AT-SPI dispatch, ego reload, Oracle inputs and QEMU rollback.")
    finally:
        vm.stop()
