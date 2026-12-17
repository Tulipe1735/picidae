"""Shared window-frame perception for the native workers."""
from collections import deque
import time

from PIL import Image, ImageChops, ImageStat


def ms_since(start):
    return round((time.perf_counter() - start) * 1000)


class ChangeGate:
    """Freefall-inspired grayscale thumbnail diff gate that filters tiny UI noise."""

    def __init__(self, thumb_size=(64, 64), mad_threshold=1.2, roi_threshold=3.0):
        self.thumb_size = thumb_size
        self.mad_threshold = mad_threshold
        self.roi_threshold = roi_threshold
        self.size = None
        self.thumb = None

    def _thumbnail(self, image):
        return image.convert("L").resize(self.thumb_size, Image.Resampling.BILINEAR)

    def observe(self, image):
        size = image.size
        thumb = self._thumbnail(image)
        if self.thumb is None:
            self.size = size
            self.thumb = thumb
            return True, 255.0
        if size != self.size:
            self.size = size
            self.thumb = thumb
            return True, 255.0
        mad = ImageStat.Stat(ImageChops.difference(self.thumb, thumb)).mean[0]
        if mad >= self.mad_threshold:
            self.thumb = thumb
            return True, mad
        return False, mad

    def roi_changed(self, before, after, x, y, radius=40):
        if before.size != after.size:
            return True, 255.0
        w, h = before.size
        box = (max(0, x - radius), max(0, y - radius), min(w, x + radius), min(h, y + radius))
        if box[2] <= box[0] or box[3] <= box[1]:
            return False, 0.0
        patch_a = before.crop(box).convert("L")
        patch_b = after.crop(box).convert("L")
        mad = ImageStat.Stat(ImageChops.difference(patch_a, patch_b)).mean[0]
        return mad >= self.roi_threshold, mad


class FrameRing:
    """Bounded ring buffer keeping recent frame metadata and only the latest image."""

    def __init__(self, capacity=8):
        self.seq = 0
        self.revision = 0
        self.size = None
        self.latest_image = None
        self.history = deque(maxlen=capacity)

    def push(self, image, changed, mad):
        self.seq += 1
        if changed:
            self.revision += 1
        self.size = image.size
        self.latest_image = image
        entry = {
            "seq": self.seq,
            "revision": self.revision,
            "size": image.size,
            "changed": changed,
            "mad": round(mad, 3),
            "ts": round(time.monotonic(), 4),
        }
        self.history.append(entry)
        return entry

    def release_image(self):
        self.latest_image = None
