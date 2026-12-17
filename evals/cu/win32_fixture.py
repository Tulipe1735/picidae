"""Ephemeral Windows fixtures. All simulated typing is addressed to our own Edit HWND."""
import argparse
import ctypes as ct
from ctypes import wintypes as w
import hashlib
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import tempfile
import threading
import tkinter as tk

user = ct.WinDLL("user32", use_last_error=True)
user.GetCursorPos.argtypes = [ct.POINTER(w.POINT)]
user.GetWindowRect.argtypes = [w.HWND, ct.POINTER(w.RECT)]
user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]


def check(result, message="Win32 call failed"):
    if not result:
        raise OSError(ct.get_last_error(), message)
    return result


def post(hwnd, msg, wparam, lparam):
    check(user.PostMessageW(hwnd, msg, wparam, lparam), "PostMessageW failed")


def snapshot_pointer():
    point = w.POINT()
    check(user.GetCursorPos(ct.byref(point)))
    return (point.x, point.y)


def window_rect(hwnd):
    rect = w.RECT()
    check(user.GetWindowRect(hwnd, ct.byref(rect)))
    return [rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top]


def build(source, references):
    framework = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319"
    cache = Path(tempfile.gettempdir()) / "picidae-cu-fixtures"
    cache.mkdir(exist_ok=True)
    exe = cache / (source.stem + ".exe")
    stamp = exe.with_suffix(".sha256")
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if exe.exists() and stamp.exists() and stamp.read_text() == digest:
        return exe
    refs = ["/r:" + str(framework / (ref + ".dll")) for ref in references]
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        output = Path(tmp) / exe.name
        subprocess.run([framework / "csc.exe", "/nologo", "/optimize+", "/codepage:65001",
                        "/out:" + str(output), *refs, source], cwd=tmp, check=True,
                       stdin=subprocess.DEVNULL, stdout=sys.stderr, creationflags=subprocess.CREATE_NO_WINDOW)
        output.replace(exe)
        stamp.write_text(digest)
    return exe

parser = argparse.ArgumentParser()
parser.add_argument("--mode", choices=("uia", "canvas"), required=True)
parser.add_argument("--demo", action="store_true")
args = parser.parse_args()
check(user.SetProcessDpiAwarenessContext(ct.c_void_p(-4)))
user.GetForegroundWindow.restype = user.GetAncestor.restype = user.CreateWindowExW.restype = w.HWND
user.GetWindowLongPtrW.restype = user.SetWindowLongPtrW.restype = user.CallWindowProcW.restype = ct.c_ssize_t
user.CallWindowProcW.argtypes = [ct.c_void_p, w.HWND, w.UINT, w.WPARAM, w.LPARAM]
user.SetWindowLongPtrW.argtypes = [w.HWND, ct.c_int, ct.c_void_p]
Proc = ct.WINFUNCTYPE(ct.c_ssize_t, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
root = tk.Tk()
root.withdraw()
root.title("CU Typist")
root.geometry("430x150+690+140")
root.configure(bg="#f4f7fa")
tk.Label(root, text="Type here while CU works", font=("Segoe UI", 13), bg="#f4f7fa").place(x=20, y=14)
root.update()
typist = user.GetAncestor(root.winfo_id(), 2)
edit = check(user.CreateWindowExW(0x200, "EDIT", "", 0x50010080, 20, 70, 384, 46, root.winfo_id(), 0, 0, 0))
forms = None
temp = tempfile.TemporaryDirectory()
state = Path(temp.name) / "canvas_state.json"


def draw():
    canvas.delete("all")
    canvas.create_text(28, 31, text="Title", anchor="w", font=("Segoe UI", 15, "bold"), fill="#17304a")
    canvas.create_rectangle(28, 58, 450, 114, outline="#078782" if editing else "#879bab",
                            width=3, fill="#e1f7f5" if editing else "#ffffff")
    canvas.create_text(42, 85, text=value, anchor="w", font=("Segoe UI", 14), fill="#162a40")
    canvas.create_rectangle(28, 147, 185, 205, outline="", fill="#087768" if ready else "#1e5099")
    canvas.create_text(107, 175, text="Preview", font=("Segoe UI", 13, "bold"), fill="white")
    label = "Ready " + value if ready else "Waiting"
    canvas.create_text(210, 175, text=label, anchor="w", font=("Segoe UI", 13), fill="#125b54")
    state.write_text(json.dumps(dict(fields={"Title": value}, text=label)))


def click(x, y):
    global editing, ready
    editing = 28 <= x <= 450 and 58 <= y <= 114
    if 28 <= x <= 185 and 147 <= y <= 205:
        ready = True
    draw()


messages = queue.SimpleQueue()


@Proc
def canvas_proc(hwnd, msg, key, data):
    # Let the Tk loop render outside the native window procedure.
    if msg in (0x201, 0x202, 0xB1, 0x102):
        messages.put((msg, key, data))
        return 0
    return user.CallWindowProcW(original, hwnd, msg, key, data)


def apply_messages():
    global value, selected
    while not messages.empty():
        msg, key, data = messages.get()
        if msg == 0x201:
            click(data & 0xffff, data >> 16)
        elif editing and msg == 0xB1:
            selected = True
        elif editing and msg == 0x102:
            if selected:
                value = ""
            selected = False
            value = value[:-1] if key == 8 else value + chr(key)
            draw()


if args.mode == "uia":
    exe = build(Path(__file__).with_name("win32_forms.cs"), ["System.Windows.Forms", "System.Drawing"])
    forms = subprocess.Popen([exe], stdin=subprocess.PIPE, stdout=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW)
    target = int(forms.stdout.readline())
    pid, title = forms.pid, "CU Forms"
else:
    window = tk.Toplevel(root)
    window.withdraw()
    title, pid = "CU Canvas", os.getpid()
    window.title(title)
    window.overrideredirect(True)
    window.geometry("480x240+120+140")
    canvas = tk.Canvas(window, bg="#f7fafc", highlightthickness=0)
    canvas.pack(expand=True, fill="both")
    value, editing, ready, selected = "", False, False, False
    draw()
    root.update()
    target = user.GetAncestor(window.winfo_id(), 2)
    style = user.GetWindowLongW(target, -20)
    user.SetWindowLongW(target, -20, style | 0x08000000)
    window.deiconify()
    root.update()
    user.SetWindowLongW(target, -20, style)
    original = check(user.SetWindowLongPtrW(canvas.winfo_id(), -4, canvas_proc))

if args.demo:
    # Keep the two demonstration windows visible without activating the target.
    user.SetWindowPos(target, -1, 0, 0, 0, 0, 0x13)
    root.attributes("-topmost", True)
root.deiconify()
root.update()
user.SetFocus(edit)
root.update()
events = []
Hook = ct.WINFUNCTYPE(None, w.HANDLE, w.DWORD, w.HWND, w.LONG, w.LONG, w.DWORD, w.DWORD)


@Hook
def focus_event(hook, event, hwnd, obj, child, thread, timestamp):
    events.append(hwnd)


user.SetWinEventHook.restype = w.HANDLE
hook = check(user.SetWinEventHook(3, 3, None, focus_event, 0, 0, 0))
baseline = snapshot_pointer()
foreground = user.GetForegroundWindow()
metrics = dict(samples=0, pointerChanges=0, foregroundChanges=0, overlaySamples=0, renderedFrames=0,
               overlayForeground=0, targetForeground=0, overlayStyles=True, overlayCoversTarget=True)
phrase = "abcdefghijklmnopqrstuvwx"
commands = queue.Queue()


def send(**data):
    print(json.dumps(data), flush=True)


def sample():
    front = user.GetForegroundWindow()
    metrics["samples"] += 1
    metrics["pointerChanges"] += snapshot_pointer() != baseline
    metrics["foregroundChanges"] += front != foreground
    metrics["targetForeground"] += front == target
    overlay = user.FindWindowW(None, "CU Cursor Overlay")
    if overlay and user.IsWindowVisible(overlay):
        metrics["overlaySamples"] += 1
        metrics["renderedFrames"] = max(metrics["renderedFrames"], user.GetPropW(overlay, "CU.RenderedFrames"))
        metrics["overlayForeground"] += front == overlay or overlay in events
        mask = 0x080800A8
        metrics["overlayStyles"] &= user.GetWindowLongW(overlay, -20) & mask == mask
        left, top, width, height = window_rect(overlay)
        metrics["overlayRect"] = [left, top, width, height]
        x, y, w0, h0 = window_rect(target)
        metrics["overlayCoversTarget"] &= left <= x and top <= y and left+width >= x+w0 and top+height >= y+h0
    root.after(10, sample)


def type_next(text):
    if text:
        post(edit, 0x0102, ord(text[0]), 1)
        root.after(45, type_next, text[1:])


def typed():
    buf = ct.create_unicode_buffer(1024)
    user.GetWindowTextW(edit, buf, len(buf))
    return buf.value


def process():
    apply_messages()
    while not commands.empty():
        cmd = commands.get()
        if cmd in ("close", ""):
            root.quit()
            return
        if cmd == "type":
            type_next(phrase)
        elif cmd == "restore":
            canvas.configure(bg="#233849")
            root.after(240, lambda: canvas.configure(bg="#f7fafc"))
        elif cmd == "takeover":
            if user.GetForegroundWindow() == typist:
                window.focus_force()
            else:
                # WSL processes may not take foreground. Exercise the real out-of-context hook
                # with a test event for our own HWND, leaving the user's app in front.
                user.NotifyWinEvent(3, target, 0, 0)
        elif cmd == "hide":
            window.withdraw()
        elif cmd == "status":
            send(**metrics, foregroundTypist=user.GetForegroundWindow() == typist,
                 targetForegroundEvent=target in events, foreignActivations=sum(h != foreground for h in events),
                 typed=None if args.demo else typed(), editFocused=user.GetFocus() == edit)
    root.after(5, process)


def read_commands():
    for line in sys.stdin:
        commands.put(line.strip())
    commands.put("")


def start():
    send(pid=pid, title=title, state=str(state), phrase=phrase, foregroundTypist=user.GetForegroundWindow() == typist)
    threading.Thread(target=read_commands, daemon=True).start()
    sample()
    process()


root.after(320, start)
try:
    root.mainloop()
finally:
    user.UnhookWinEvent(w.HANDLE(hook))
    if forms:
        forms.stdin.close()
        forms.wait(timeout=3)
    else:
        user.SetWindowLongPtrW(canvas.winfo_id(), -4, original)
    root.destroy()
    temp.cleanup()
