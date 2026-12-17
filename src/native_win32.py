"""Single-HWND UI Automation and PrintWindow worker. Run with Windows Python."""
import base64
import ctypes as ct
from ctypes import wintypes as w
import io
import json
from pathlib import Path
import queue
import re
import subprocess
import sys
import threading
import time

from PIL import Image
from change_gate import ChangeGate, FrameRing, ms_since
from pixel_win32 import InvalidInput, check, owner, send_click, send_text, snapshot_pointer, user, window_rect
from win32_build import build


kernel = ct.WinDLL("kernel32", use_last_error=True)
gdi = ct.WinDLL("gdi32", use_last_error=True)
kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
kernel.OpenProcess.restype = w.HANDLE
kernel.GetProcessTimes.argtypes = [w.HANDLE] + [ct.POINTER(w.FILETIME)] * 4
kernel.QueryFullProcessImageNameW.argtypes = [w.HANDLE, w.DWORD, w.LPWSTR, ct.POINTER(w.DWORD)]
user.IsWindowVisible.argtypes = user.IsIconic.argtypes = user.GetWindowTextLengthW.argtypes = [w.HWND]
user.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, ct.c_int]
kernel.CloseHandle.argtypes = [w.HANDLE]
user.GetForegroundWindow.restype = w.HWND
user.PrintWindow.argtypes = [w.HWND, w.HDC, w.UINT]
gdi.CreateCompatibleDC.argtypes = [w.HDC]
gdi.CreateCompatibleDC.restype = w.HDC
gdi.CreateDIBSection.argtypes = [w.HDC, ct.c_void_p, w.UINT, ct.POINTER(ct.c_void_p), w.HANDLE, w.DWORD]
gdi.CreateDIBSection.restype = w.HBITMAP
gdi.SelectObject.argtypes = [w.HDC, w.HANDLE]
gdi.SelectObject.restype = w.HANDLE
gdi.DeleteObject.argtypes = gdi.DeleteDC.argtypes = [w.HANDLE]
WinEvent = ct.WINFUNCTYPE(None, w.HANDLE, w.DWORD, w.HWND, w.LONG, w.LONG, w.DWORD, w.DWORD)
user.SetWinEventHook.argtypes = [w.DWORD, w.DWORD, w.HMODULE, WinEvent, w.DWORD, w.DWORD, w.DWORD]
user.SetWinEventHook.restype = w.HANDLE
user.UnhookWinEvent.argtypes = [w.HANDLE]


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def process_birth(pid):
    process = check(kernel.OpenProcess(0x1000, False, pid))
    try:
        birth, scratch = w.FILETIME(), w.FILETIME()
        check(kernel.GetProcessTimes(process, ct.byref(birth), *[ct.byref(scratch) for _ in range(3)]))
        return birth.dwHighDateTime, birth.dwLowDateTime
    finally:
        kernel.CloseHandle(process)


def process_name(pid):
    process = check(kernel.OpenProcess(0x1000, False, pid))
    try:
        size = w.DWORD(32768)
        path = ct.create_unicode_buffer(size.value)
        check(kernel.QueryFullProcessImageNameW(process, 0, path, ct.byref(size)))
        return Path(path.value).name
    finally:
        kernel.CloseHandle(process)


def find_window(pid, title, pattern=None, process=None):
    windows = []

    @ct.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def visit(hwnd, _):
        if user.IsWindowVisible(hwnd):
            windows.append(hwnd)
        return True

    # Keep exceptions outside the ctypes callback so a failed lookup cannot
    # silently turn an ambiguous selection into a unique one.
    check(user.EnumWindows(visit, 0))
    matches = []
    for hwnd in windows:
        size = user.GetWindowTextLengthW(hwnd)
        if not size:
            continue
        name = ct.create_unicode_buffer(size + 2)
        length = user.GetWindowTextW(hwnd, name, len(name))
        if not length or length > size or (title and name.value != title) or (pattern and not pattern.search(name.value)):
            continue
        actual = owner(hwnd)
        if pid and actual != pid:
            continue
        if process and process_name(actual).casefold() != process.casefold():
            continue
        matches.append(hwnd)
    require(len(matches) == 1, "Missing or ambiguous target")
    return matches[0]


def capture(hwnd, rect):
    width, height = rect[2:]
    require(width > 0 and height > 0 and width * height <= 4096**2, "Unsupported window dimensions")
    # BITMAPINFOHEADER, top-down 32-bit BI_RGB. Never read a desktop DC.
    header = (w.DWORD * 10)(40, width, -height, (32 << 16) | 1)
    pixels = ct.c_void_p()
    dc = check(gdi.CreateCompatibleDC(None))
    bitmap = previous = None
    try:
        bitmap = check(gdi.CreateDIBSection(dc, header, 0, ct.byref(pixels), None, 0))
        previous = check(gdi.SelectObject(dc, bitmap))
        check(user.PrintWindow(hwnd, dc, 2))  # PW_RENDERFULLCONTENT
        gdi.GdiFlush()
        data = ct.string_at(pixels, width * height * 4)
        return Image.frombytes("RGB", (width, height), data, "raw", "BGRX")
    finally:
        if previous:
            gdi.SelectObject(dc, previous)
        if bitmap:
            gdi.DeleteObject(bitmap)
        gdi.DeleteDC(dc)


output_lock = threading.Lock()


def emit(result):
    with output_lock:
        print(json.dumps(result), flush=True)


class Window:
    def __init__(self, pid, title, pattern="", process=""):
        self.selector = (pid, title, re.compile(pattern) if pattern else None, process)
        self.hwnd = find_window(*self.selector)
        self.pid = owner(self.hwnd)
        self.birth = process_birth(self.pid)
        self.rect = window_rect(self.hwnd)
        self.interrupted = None
        self.gate, self.ring = ChangeGate(), FrameRing()
        self.pending = None
        self.ready = threading.Event()
        threading.Thread(target=self.watch, daemon=True).start()
        require(self.ready.wait(3), "WinEvent hook initialization failed")
        self.guard()
        helper = build(Path(__file__).with_name("uia_win32.cs"),
                       ["WPF/UIAutomationClient", "WPF/UIAutomationTypes", "WPF/WindowsBase"])
        self.uia = subprocess.Popen([helper, str(self.hwnd)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    encoding="utf-8", creationflags=subprocess.CREATE_NO_WINDOW)

    def watch(self):
        @WinEvent
        def event(hook, kind, hwnd, obj, child, thread, timestamp):
            if hwnd != self.hwnd or self.interrupted:
                return
            if kind == 3:  # EVENT_SYSTEM_FOREGROUND, including transient takeovers
                self.interrupted = "User takeover"
            elif obj == 0 and child == 0:
                self.interrupted = "Window disappeared"
            if self.interrupted:
                emit({"interrupted": self.interrupted})
                # Cancel a slow provider walk even if foreground has already moved on.
                helper = getattr(self, "uia", None)
                if helper:
                    helper.kill()

        hooks = [check(user.SetWinEventHook(low, high, None, event, 0, 0, 0))
                 for low, high in [(3, 3), (0x8001, 0x8001), (0x8003, 0x8003)]]
        self.ready.set()
        msg = w.MSG()
        while user.GetMessageW(ct.byref(msg), None, 0, 0) > 0:
            user.TranslateMessage(ct.byref(msg))
            user.DispatchMessageW(ct.byref(msg))
        for hook in hooks:
            user.UnhookWinEvent(hook)

    def guard(self, identity=False):
        require(not self.interrupted, self.interrupted)
        require(user.IsWindowVisible(self.hwnd) and not user.IsIconic(self.hwnd), "Window disappeared")
        front = user.GetForegroundWindow()
        require(front, "Unknown foreground window")
        require(front != self.hwnd, "User takeover")
        if identity:
            require(owner(self.hwnd) == self.pid and process_birth(self.pid) == self.birth, "Process changed")
            require(find_window(*self.selector) == self.hwnd, "Window changed")
        self.rect = window_rect(self.hwnd)

    def query(self, command, **args):
        self.guard(True)
        self.uia.stdin.write(json.dumps(dict(command=command, **args)) + "\n")
        self.uia.stdin.flush()
        response = json.loads(self.uia.stdout.readline())
        self.guard()
        if "error" in response:
            raise RuntimeError(response["error"])
        return response

    def observe(self):
        self.guard()
        image = capture(self.hwnd, self.rect)
        changed, mad = self.gate.observe(image)
        if not changed and self.pending:
            self.pending["noise"] = max(self.pending["noise"], mad)
        return self.ring.push(image, changed, mad)

    def read(self):
        return self.query("read")

    def act_semantic(self, op, target, value=None, point=None):
        start = time.perf_counter()
        result = self.query("resolve_and_act", op=op, target=target, value=value, point=point)
        result.update(track="uia", gateMs=ms_since(start) - result.get("dispatchMs", 0), settleMs=0)
        if point is None:
            result.update(tier=1, observed=0)
        return result

    def prepare(self, op, target):
        start = time.perf_counter()
        require(op in ("fill", "click"), "Unknown action")
        self.guard(True)
        entry = self.observe()
        image = self.ring.latest_image
        stream = io.BytesIO()
        image.save(stream, "PNG")
        self.pending = dict(seq=entry["seq"], revision=entry["revision"], image=image, op=op, target=target, noise=0)
        return dict(seq=entry["seq"], revision=entry["revision"], width=image.width, height=image.height,
                    png=base64.b64encode(stream.getvalue()).decode(), captureMs=ms_since(start), windowRect=self.rect)

    def settle(self, x, y):
        start = time.perf_counter()
        previous = self.ring.latest_image
        reacted, stable = False, 0
        while time.perf_counter() - start < 0.25:
            time.sleep(0.04)
            entry = self.observe()
            image = self.ring.latest_image
            if entry["changed"] or self.gate.roi_changed(previous, image, x, y)[0]:
                reacted, stable, previous = True, 0, image
            elif reacted:
                stable += 1
                if stable >= 2:
                    break
        return dict(delivery="confirmed_visual" if stable >= 2 else "uncertain", settleMs=ms_since(start))

    def commit(self, seq, point, value=None):
        start = time.perf_counter()
        pending, self.pending = self.pending, None
        require(pending and pending["seq"] == seq, "Decision expired or already consumed")
        try:
            x, y = point["x"], point["y"]
            original = pending["image"]
            require(type(x) is int and type(y) is int and 0 <= x < original.width and 0 <= y < original.height,
                    "Point outside window")
            self.guard(True)
            entry = self.observe()
            image = self.ring.latest_image
            if not entry["changed"]:
                pending["noise"] = max(pending["noise"], entry["mad"])
            base = dict(tier=2, observed=entry["seq"] - seq, revision=entry["revision"],
                        maxNoiseMad=round(pending["noise"], 3), windowRect=self.rect)
            if pending["revision"] != entry["revision"] or original.size != image.size:
                return dict(base, decision="stale", reason="window_changed", gateMs=ms_since(start))
            changed, mad = self.gate.roi_changed(original, image, x, y)
            if changed:
                return dict(base, decision="stale", reason="target_roi_changed", roiMad=round(mad, 3),
                            gateMs=ms_since(start))
            result = self.act_semantic(pending["op"], pending["target"], value, point)
            if result["decision"] != "fallback":
                return {**base, **result, "gateMs": ms_since(start) - result.get("dispatchMs", 0)}
            self.guard(True)
            # Provider lookup may block. Recheck the actual pixels before posting.
            last = self.observe()
            base.update(observed=last["seq"] - seq, revision=last["revision"])
            if last["revision"] != pending["revision"] or self.gate.roi_changed(
                    original, self.ring.latest_image, x, y)[0]:
                return dict(base, decision="stale", reason="window_changed", gateMs=ms_since(start))
            base["maxNoiseMad"] = max(base["maxNoiseMad"], last["mad"])
            self.guard()
            base.update(track="win32_pixel", gateMs=ms_since(start), windowRect=self.rect)
            before = snapshot_pointer()
            dispatch = time.perf_counter()
            try:
                if pending["op"] == "fill":
                    send_text(self.hwnd, x, y, value)
                else:
                    send_click(self.hwnd, x, y)
            except InvalidInput as error:
                return dict(base, decision="blocked", reason=str(error))
            self.guard()
            base.update(dispatchMs=ms_since(dispatch), pointerUnchanged=before == snapshot_pointer())
            return dict(base, decision="dispatched", **self.settle(x, y))
        finally:
            self.ring.release_image()


def run():
    check(user.SetProcessDpiAwarenessContext(ct.c_void_p(-4)))
    sys.stdin.reconfigure(encoding="utf-8")
    window = Window(int(sys.argv[1]), *sys.argv[2:])
    commands = {name: getattr(window, name) for name in ("act_semantic", "prepare", "commit", "read")}
    lines = queue.Queue()

    def read_lines():
        for line in sys.stdin:
            lines.put(line)
        lines.put(None)
        # Parent closed its pipe. Break a blocked UIA provider read as well.
        if window.uia.poll() is None:
            window.uia.kill()

    threading.Thread(target=read_lines, daemon=True).start()
    try:
        while not window.interrupted:
            try:
                line = lines.get(timeout=0.05 if window.pending else None)
            except queue.Empty:
                try:
                    window.observe()
                except Exception as error:
                    emit({"interrupted": str(error)})
                    break
                continue
            if line is None:
                break
            request = json.loads(line)
            emit(commands[request.pop("command")](**request))
    finally:
        try:
            window.uia.stdin.close()
            window.uia.wait(timeout=1)
        except (BrokenPipeError, subprocess.TimeoutExpired):
            window.uia.kill()
            window.uia.wait()


if __name__ == "__main__":
    try:
        run()
    except Exception as error:
        emit({"error": str(error)})
