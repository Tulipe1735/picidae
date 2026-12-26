# Runs exclusively via OSWorld /execute inside a disposable guest snapshot.
import json
import os
from pathlib import Path
import subprocess
import sys
import time

os.environ.update(DISPLAY=":0", XDG_RUNTIME_DIR=f"/run/user/{os.getuid()}",
                  DBUS_SESSION_BUS_ADDRESS=f"unix:path=/run/user/{os.getuid()}/bus")
action = json.loads(sys.argv[1])
title = action["title"]
if action["file"]:
    path = Path.home() / action["file"]
    if path.resolve().parent != Path.home() / "Desktop" or not path.is_file() or path.is_symlink():
        raise ValueError("Not a desktop artifact")
    viewers = {**dict.fromkeys((".txt", ".csv", ".md", ".ics", ".json"), "gedit"),
               **dict.fromkeys((".gif", ".png", ".jpg", ".jpeg"), "eog"), ".pdf": "evince"}
    viewer = viewers[path.suffix.lower()]
    subprocess.Popen(["/usr/bin/" + viewer, str(path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(25):
        time.sleep(.2)
        output = subprocess.check_output(["wmctrl", "-l"], text=True)
        names = [line.split(None, 3)[3] for line in output.splitlines() if path.name in line and len(line.split(None, 3)) == 4]
        if len(names) == 1:
            title = names[0]
            break
    else:
        raise RuntimeError("Cannot identify the opened document")
if not title:
    raise ValueError("Missing window")
# Keep Picidae's normal background-window takeover protection intact.
guard = subprocess.Popen(["zenity", "--info", "--title=Picidae probe", "--text=Inspecting"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    time.sleep(.8)
    if guard.poll() is not None:
        raise RuntimeError("Cannot establish guest focus guard")
    with subprocess.Popen(["/tmp/picidae-native", "worker", "--platform", "x11", "--title", title],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as worker:
        def request(command):
            worker.stdin.write(json.dumps(command) + "\n")
            worker.stdin.flush()
            line = worker.stdout.readline()
            if not line:
                raise RuntimeError("Rust worker closed")
            answer = json.loads(line)
            if "error" in answer or "interrupted" in answer:
                raise RuntimeError(str(answer))
            return answer

        def read():
            value = request({"command": "read"})
            if not value["hasA11y"]:
                raise RuntimeError("No AT-SPI tree")
            return {"text": value["text"][:5000], "fields": dict(list(value["fields"].items())[:30])}

        evidence = {"title": title, "before": read()}
        if action["target"]:
            dispatch = request({"command": "act_semantic", "op": "click", "target": action["target"]})
            if dispatch.get("decision") != "dispatched" or dispatch.get("track") != "atspi":
                raise RuntimeError(str(dispatch))
            evidence["dispatch"] = dispatch
            time.sleep(.5)
        evidence["after"] = read()
        print(json.dumps(evidence))
finally:
    guard.terminate()
    guard.wait(timeout=3)
