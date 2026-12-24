"""Record only the live protected observation display. No access to the app or browser."""

import io
import os
import subprocess
import time

from PIL import Image
from Xlib import X, display


class Recorder:
    def __init__(self, folder):
        self.folder = folder
        self.process = None

    def show(self, png):
        img = Image.open(io.BytesIO(png)).convert("RGB")
        w, h = img.size
        if not self.process:
            self.display = display.Display(os.environ["PICIDAE_DISPLAY"])
            root = self.display.screen().root
            assert (root.get_geometry().width, root.get_geometry().height) == (w, h)
            self.win = root.create_window(
                0, 0, w, h, 0, 24, X.InputOutput, X.CopyFromParent
            )
            self.win.map()
            self.gc = self.win.create_gc()
            self.display.sync()
        for y in range(0, h, 32):
            part = img.crop((0, y, w, min(y + 32, h)))
            self.win.put_image(
                self.gc,
                0,
                y,
                w,
                part.height,
                X.ZPixmap,
                24,
                0,
                part.tobytes("raw", "BGRX"),
            )
        self.display.sync()
        if not self.process:
            self.process = subprocess.Popen(
                [
                    "ffmpeg",
                    "-loglevel",
                    "error",
                    "-f",
                    "x11grab",
                    "-framerate",
                    "12",
                    "-draw_mouse",
                    "0",
                    "-video_size",
                    f"{w}x{h}",
                    "-i",
                    os.environ["PICIDAE_DISPLAY"],
                    "-an",
                    "-c:v",
                    "libx264",
                    "-threads",
                    "2",
                    "-pix_fmt",
                    "yuv420p",
                    "-movflags",
                    "+faststart",
                    str(self.folder / "screen.mp4"),
                ],
                stdin=subprocess.PIPE,
            )
        time.sleep(0.55)

    def close(self):
        if self.process:
            self.process.communicate(b"q", timeout=15)
            self.display.close()
