import json
import os
import shutil
import tempfile
from contextlib import contextmanager
import socket
import subprocess
import time
from pathlib import Path

import requests

def _free_port(preferred: int) -> int:
    for port in (preferred, 0):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(("127.0.0.1", port))
                return int(s.getsockname()[1])
        except OSError:
            continue
    raise RuntimeError(f"Could not allocate free port (preferred={preferred})")


class QemuV2VM:
    def __init__(self, base_qcow2: Path, ram_mb: int = 6144, cpus: int = 4) -> None:
        self.base_qcow2 = base_qcow2.resolve()
        self.server_port = _free_port(15000)
        self.chromium_port = _free_port(19222)
        self.vlc_port = _free_port(18080)
        self.ram_mb = ram_mb
        self.cpus = cpus
        self.proc: subprocess.Popen | None = None
        self.overlay_path: Path | None = None
        self.session = requests.Session()
        self.session.trust_env = False

    @property
    def server_url(self) -> str:
        return f"http://127.0.0.1:{self.server_port}"

    def start(self, ready_timeout: int = 180, *, restore=None, checkpoint="picidae-final") -> int:
        self.stop()
        tmp_dir = Path("/tmp/osworld-v2-overlays")
        tmp_dir.mkdir(parents=True, exist_ok=True)
        self.overlay_path = tmp_dir / f"v2-overlay-{os.getpid()}-{int(time.time()*1000)}.qcow2"
        if restore:
            shutil.copyfile(restore, self.overlay_path)
        else:
            self.create_overlay()
        return self.boot(ready_timeout, checkpoint if restore else None)

    def create_overlay(self):
        subprocess.run(
            ["qemu-img", "create", "-f", "qcow2", "-b", str(self.base_qcow2), "-F", "qcow2", str(self.overlay_path)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )

    def boot(self, ready_timeout, restore):
        t0 = time.perf_counter()
        netdev = (
            f"user,id=net0,"
            f"hostfwd=tcp:127.0.0.1:{self.server_port}-:5000,"
            f"hostfwd=tcp:127.0.0.1:{self.chromium_port}-:9222,"
            f"hostfwd=tcp:127.0.0.1:{self.vlc_port}-:8080"
        )
        self.monitor = tempfile.TemporaryDirectory(prefix="picidae-qmp-")
        self.qmp_path = self.monitor.name + "/qmp"
        cmd = [
            "qemu-system-x86_64",
            "-qmp", f"unix:{self.qmp_path},server=on,wait=off",
            "-enable-kvm",
            "-cpu", "host",
            "-smp", str(self.cpus),
            "-m", str(self.ram_mb),
            "-drive", f"file={self.overlay_path},format=qcow2,if=virtio,cache=unsafe",
            "-netdev", netdev,
            "-device", "virtio-net-pci,netdev=net0",
            "-vga", "virtio",
            "-display", "none",
        ]
        if restore:
            cmd.extend(["-loadvm", restore])
        self.proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        self.wait_ready(ready_timeout)
        return round((time.perf_counter() - t0) * 1000)

    def wait_ready(self, ready_timeout):
        deadline = time.monotonic() + ready_timeout
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                err = self.proc.stderr.read().decode("utf-8", errors="replace") if self.proc.stderr else ""
                raise RuntimeError(f"QEMU exited early (rc={self.proc.returncode}): {err}")
            try:
                r = self.session.get(f"{self.server_url}/screenshot", timeout=(3, 15))
                if r.status_code == 200 and r.content[:4] == b"\x89PNG":
                    return
            except requests.RequestException:
                pass
            time.sleep(1.5)
        raise TimeoutError(f"OSWorld 2.1 VM unavailable after {ready_timeout}s")

    def checkpoint(self, name="picidae-final"):
        self._snapshot("savevm", name)

    def _snapshot(self, operation, name="picidae-delivery"):
        # Private QMP socket. Only the scheduler can roll back a delivery.
        self.session.close()
        with socket.socket(socket.AF_UNIX) as sock:
            sock.settimeout(600)
            sock.connect(self.qmp_path)
            with sock.makefile("rwb", buffering=0) as stream:
                if "QMP" not in json.loads(stream.readline()):
                    raise RuntimeError("QMP handshake failed")
                for command in [{"execute": "qmp_capabilities"}, {
                    "execute": "human-monitor-command",
                    "arguments": {"command-line": operation + " " + name},
                }]:
                    stream.write(json.dumps(command).encode() + b"\n")
                    while True:
                        reply = json.loads(stream.readline())
                        if "event" not in reply:
                            break
                    if "error" in reply or reply["return"] not in ({}, ""):
                        raise RuntimeError(f"QEMU {operation} failed: {reply}")

    @contextmanager
    def isolated_probe(self):
        self._snapshot("savevm")
        try:
            yield
        finally:
            self._snapshot("loadvm")
            self.session.close()
            try:
                self.wait_ready(30)
            except TimeoutError:
                # Recreate user networking from the same saved RAM and disk,
                # keeping all forwarded ports stable for DesktopEnv.
                disk = self.overlay_path
                self.overlay_path = None
                self.stop()
                self.overlay_path = disk
                self.boot(180, "picidae-delivery")
            self._snapshot("delvm")

    def install_worker(self, binary):
        # A restored TCP connection can close after the readiness request.
        # Replacing this private worker and setting its mode are idempotent.
        for attempt in range(3):
            try:
                return self._upload_worker(binary)
            except (requests.ConnectionError, requests.Timeout):
                if attempt == 2:
                    raise
                self.session.close()
                self.wait_ready(60)

    def _upload_worker(self, binary):
        with binary.open("rb") as worker:
            result = self.session.post(self.server_url + "/setup/upload",
                                       data={"file_path": "/tmp/picidae-native"},
                                       files={"file_data": ("picidae-native", worker)}, timeout=40)
            result.raise_for_status()
        result = self.session.post(self.server_url + "/execute", timeout=10, json={
            "command": ["/bin/chmod", "700", "/tmp/picidae-native"], "shell": False})
        result.raise_for_status()
        if result.json()["returncode"] != 0:
            raise RuntimeError("Cannot deploy guest executor")

    def stop(self, *, retain=None) -> None:
        if self.proc is not None:
            try:
                self.proc.terminate()
                self.proc.wait(timeout=8)
            except Exception:
                try:
                    self.proc.kill()
                    self.proc.wait(timeout=3)
                except Exception:
                    pass
            self.proc = None
        if getattr(self, "monitor", None):
            self.monitor.cleanup()
            self.monitor = None
        if self.overlay_path is not None and self.overlay_path.exists():
            if retain:
                if retain.exists():
                    raise FileExistsError(retain)
                with self.overlay_path.open("rb") as disk:
                    os.fsync(disk.fileno())
                subprocess.run(["qemu-img", "check", "-q", str(self.overlay_path)], check=True)
                shutil.move(self.overlay_path, retain)
                self.overlay_path = None
                return
            try:
                self.overlay_path.unlink()
            except OSError:
                pass
            self.overlay_path = None
