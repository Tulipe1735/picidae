"""Single-window X11/AT-SPI backend with event-driven preemption and on-demand ChangeGate."""
import base64
from collections import deque
import io
import json
import select
import sys
import time
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from pixel_x11 import InvalidInput, send_click, send_text, snapshot_pointer


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def unique(items):
    items = list(items)
    require(len(items) == 1, "Missing or ambiguous target")
    return items[0]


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


class Window:
    def __init__(self, pid, title, mad_threshold=1.2):
        import gi
        from Xlib import X, display
        from Xlib.ext import composite

        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi

        self.X = X
        self.Atspi = Atspi
        self.pid, self.title = pid, title
        self.birth = self.start_time()
        self.conn = display.Display()
        self.root = self.conn.screen().root
        self.conn.composite_query_version()
        self.window = self.find_window()
        self.frame = self.find_frame()
        self.window.change_attributes(event_mask=X.FocusChangeMask | X.StructureNotifyMask)
        self.window.composite_redirect_window(composite.RedirectAutomatic)
        self.conn.sync()
        self.gate = ChangeGate(mad_threshold=mad_threshold)
        self.ring = FrameRing(capacity=8)
        self.pending = None

    def children(self, node):
        for i in range(node.get_child_count()):
            yield node.get_child_at_index(i)

    def controls(self, node):
        roles = (self.Atspi.Role.TEXT, self.Atspi.Role.PUSH_BUTTON, self.Atspi.Role.LABEL)
        for child in self.children(node):
            child.clear_cache()
            if child.get_role() in roles:
                yield child
            else:
                yield from self.controls(child)

    def start_time(self):
        return Path(f"/proc/{self.pid}/stat").read_text().rsplit(")", 1)[1].split()[19]

    def prop(self, window, name):
        value = window.get_full_property(self.conn.intern_atom(name), self.X.AnyPropertyType)
        return value.value if value else []

    def find_window(self):
        windows = (
            self.conn.create_resource_object("window", xid)
            for xid in self.prop(self.root, "_NET_CLIENT_LIST")
        )
        return unique(
            w for w in windows
            if list(self.prop(w, "_NET_WM_PID")) == [self.pid]
            and bytes(self.prop(w, "_NET_WM_NAME")).decode() == self.title
        )

    def find_frame(self):
        apps = [
            a for a in self.children(self.Atspi.get_desktop(0))
            if a.get_process_id() == self.pid
        ]
        if not apps:
            return None
        frames = [
            w for w in self.children(unique(apps))
            if w.get_name() == self.title and w.get_role() == self.Atspi.Role.FRAME
        ]
        return unique(frames) if frames else None

    def drain_events(self):
        while self.conn.pending_events():
            event = self.conn.next_event()
            if event.type == self.X.FocusIn:
                raise RuntimeError("User takeover")
            if event.type in (self.X.UnmapNotify, self.X.DestroyNotify):
                raise RuntimeError("Window disappeared")

    def guard(self, check_process=False):
        self.drain_events()
        if check_process:
            require(self.birth == self.start_time(), "Process changed")
        active = list(self.prop(self.root, "_NET_ACTIVE_WINDOW"))
        require(len(active) == 1 and active[0], "Unknown foreground window")
        if active[0] == self.window.id:
            raise RuntimeError("User takeover")

    def capture_image(self):
        require(self.window.get_attributes().map_state == self.X.IsViewable, "Window hidden")
        pixmap = self.window.composite_name_window_pixmap()
        try:
            geo = pixmap.get_geometry()
            size = (geo.width, geo.height)
            require(geo.depth == 24 and geo.width * geo.height <= 4096 * 4096, "Unsupported X11 image")
            pixels = pixmap.get_image(0, 0, *size, self.X.ZPixmap, 0xFFFFFFFF).data
        finally:
            pixmap.free()
        return Image.frombytes("RGB", size, pixels, "raw", "BGRX")

    def observe(self):
        self.guard(check_process=False)
        image = self.capture_image()
        changed, mad = self.gate.observe(image)
        if not changed and self.pending is not None:
            self.pending["max_noise_mad"] = max(self.pending["max_noise_mad"], mad)
        return self.ring.push(image, changed, mad)

    def _window_size(self):
        geo = self.window.get_geometry()
        return (geo.width, geo.height)

    def _node_box(self, node):
        rect = node.get_extents(self.Atspi.CoordType.SCREEN)
        origin = self.root.translate_coords(self.window, 0, 0)
        return (rect.x - origin.x, rect.y - origin.y, rect.width, rect.height)

    def _check_control_ready(self, node, op, win_size):
        states = node.get_state_set()
        for state in (self.Atspi.StateType.ENABLED, self.Atspi.StateType.SHOWING, self.Atspi.StateType.VISIBLE):
            if not states.contains(state):
                return None, "Inactive control"
        if op == "fill" and not states.contains(self.Atspi.StateType.EDITABLE):
            return None, "Read-only field"
        box = self._node_box(node)
        x, y, w, h = box
        if not (0 <= x < x + w <= win_size[0] and 0 <= y < y + h <= win_size[1]):
            return None, "Control outside window"
        return box, None

    def try_resolve_semantic(self, op, name, point=None):
        require(self.find_window().id == self.window.id, "Window changed")
        if self.frame is None:
            return None, None, None
        require(self.find_frame() == self.frame, "Window changed")
        role = {"fill": self.Atspi.Role.TEXT, "click": self.Atspi.Role.PUSH_BUTTON}[op]
        win_size = self.ring.size or self._window_size()
        matches = [n for n in self.controls(self.frame) if n.get_role() == role and n.get_name() == name]
        if len(matches) == 1:
            box, reason = self._check_control_ready(matches[0], op, win_size)
            if reason:
                return None, None, reason
            if point is not None:
                x, y, w, h = box
                if not (x <= point["x"] < x + w and y <= point["y"] < y + h):
                    return None, None, "Point disagrees with native control"
            return matches[0], box, None
        if point is not None:
            # Fallback spatial hit-test against AT-SPI controls of the expected role.
            hits = []
            for n in self.controls(self.frame):
                if n.get_role() == self.Atspi.Role.LABEL:
                    continue
                x, y, w, h = self._node_box(n)
                if x <= point["x"] < x + w and y <= point["y"] < y + h:
                    if n.get_role() != role:
                        return None, None, "Point disagrees with native control"
                    box, reason = self._check_control_ready(n, op, win_size)
                    if reason:
                        return None, None, reason
                    hits.append((n, box))
            if len(hits) == 1:
                return hits[0][0], hits[0][1], None
            if not hits:
                return None, None, None
        return None, None, "Missing or ambiguous semantic control"

    def _dispatch_semantic(self, node, op, value):
        if op == "fill":
            require(isinstance(value, str), "Missing field value")
            delivered = node.set_text_contents(value)
        else:
            index = unique(i for i in range(node.get_n_actions()) if node.get_action_name(i) == "click")
            delivered = node.do_action(index)
        require(delivered, "Dispatch unconfirmed")

    def _settle_after_vision(self, point=None):
        """Pixel delivery needs a reaction followed by two stable observations."""
        start = time.perf_counter()
        deadline = start + (0.2 if point else 0.16)
        stable = 0
        reacted = False
        previous = self.ring.latest_image
        while time.perf_counter() < deadline:
            time.sleep(min(0.04, max(0, deadline - time.perf_counter())))
            entry = self.observe()
            current = self.ring.latest_image
            local = point and self.gate.roi_changed(previous, current, point["x"], point["y"])[0]
            if entry["changed"] or local:
                reacted = True
                stable = 0
                previous = current
            elif reacted or not point:
                stable += 1
                if stable >= 2:
                    break
        return ms_since(start), reacted and stable >= 2

    def _dispatch_pixel(self, op, point, value, gate_start):
        require(op in ("click", "fill"), "Unsupported pixel action")
        self.guard(check_process=True)
        before = snapshot_pointer(self.root)
        result = {"track": "x11_pixel", "gateMs": ms_since(gate_start)}
        start = time.perf_counter()
        args = (self.conn, self.root, self.window, point["x"], point["y"])
        try:
            if op == "fill":
                send_text(*args, value)
            else:
                send_click(*args)
        except InvalidInput as error:
            return {**result, "decision": "blocked", "reason": str(error)}
        self.guard()
        unchanged = snapshot_pointer(self.root) == before
        dispatch_ms = ms_since(start)
        settle_ms, confirmed = self._settle_after_vision(point)
        return {
            **result,
            "decision": "dispatched",
            "pointerUnchanged": unchanged,
            "delivery": "confirmed_visual" if confirmed else "uncertain",
            "dispatchMs": dispatch_ms,
            "settleMs": settle_ms,
        }

    def act_semantic(self, op, target, value=None):
        """Tier 1 fast path: zero capture, zero VLM, direct AT-SPI semantic dispatch."""
        gate_start = time.perf_counter()
        self.guard(check_process=True)
        if self.frame is None:
            return {"decision": "fallback", "tier": 1, "reason": "No AT-SPI accessibility tree",
                    "gateMs": ms_since(gate_start)}
        node, box, reason = self.try_resolve_semantic(op, target)
        gate_ms = ms_since(gate_start)
        if node is None:
            return {"decision": "fallback", "tier": 1, "reason": reason, "gateMs": gate_ms}
        dispatch_start = time.perf_counter()
        self._dispatch_semantic(node, op, value)
        self.guard(check_process=False)
        dispatch_ms = ms_since(dispatch_start)
        return {
            "decision": "dispatched",
            "tier": 1,
            "track": "atspi",
            "box": list(box),
            "gateMs": gate_ms,
            "dispatchMs": dispatch_ms,
            "settleMs": 0,
            "observed": 0,
        }

    def prepare(self, op, target):
        """Tier 2 slow path: capture frame, arm on-demand ChangeGate, and send PNG to VLM."""
        start = time.perf_counter()
        self.guard(check_process=True)
        entry = self.observe()
        image = self.ring.latest_image
        stream = io.BytesIO()
        image.save(stream, "PNG")
        capture_ms = ms_since(start)
        self.pending = {
            "seq": entry["seq"],
            "revision": entry["revision"],
            "size": image.size,
            "op": op,
            "target": target,
            "image": image,
            "max_noise_mad": 0.0,
        }
        return {
            "seq": entry["seq"],
            "revision": entry["revision"],
            "width": image.size[0],
            "height": image.size[1],
            "captureMs": capture_ms,
            "png": base64.b64encode(stream.getvalue()).decode(),
        }

    def commit(self, seq, point, value=None):
        """Verify freshness, prefer a matching control, then allow window-local events."""
        pending, self.pending = self.pending, None
        require(pending and seq == pending["seq"], "Decision expired or already consumed")
        try:
            gate_start = time.perf_counter()
            self.guard(check_process=True)
            entry = self.observe()
            latest = self.ring.latest_image
            observed = entry["seq"] - seq
            base = {
                "tier": 2,
                "observed": observed,
                "revision": entry["revision"],
                "maxNoiseMad": round(pending["max_noise_mad"], 3),
            }
            if entry["revision"] != pending["revision"] or latest.size != pending["size"]:
                return {**base, "decision": "stale", "reason": "window_changed", "gateMs": ms_since(gate_start)}
            px, py = point["x"], point["y"]
            require(0 <= px < latest.size[0] and 0 <= py < latest.size[1], "Point outside window")
            roi_stale, roi_mad = self.gate.roi_changed(pending["image"], latest, px, py)
            if roi_stale:
                return {
                    **base,
                    "decision": "stale",
                    "reason": "target_roi_changed",
                    "roiMad": round(roi_mad, 3),
                    "gateMs": ms_since(gate_start),
                }
            # Track A: resolve AT-SPI semantic control hit by point.
            node, box, reason = self.try_resolve_semantic(pending["op"], pending["target"], point=point)
            gate_ms = ms_since(gate_start)
            if node is None:
                if reason is None:
                    return {**base, **self._dispatch_pixel(pending["op"], point, value, gate_start)}
                # A known but unsafe or contradictory control must not be bypassed.
                return {
                    **base,
                    "decision": "blocked",
                    "track": "atspi",
                    "reason": reason,
                    "gateMs": gate_ms,
                }
            dispatch_start = time.perf_counter()
            self._dispatch_semantic(node, pending["op"], value)
            self.guard(check_process=False)
            dispatch_ms = ms_since(dispatch_start)
            settle_ms, _ = self._settle_after_vision()
            return {
                **base,
                "decision": "dispatched",
                "track": "atspi",
                "box": list(box),
                "gateMs": gate_ms,
                "dispatchMs": dispatch_ms,
                "settleMs": settle_ms,
            }
        finally:
            self.ring.release_image()

    def read(self):
        self.guard(check_process=True)
        if self.frame is None:
            return {"hasA11y": False, "fields": {}, "text": ""}
        require(self.find_frame() == self.frame, "Window changed")
        fields, labels = {}, []
        for n in self.controls(self.frame):
            if not n.get_state_set().contains(self.Atspi.StateType.SHOWING):
                continue
            if n.get_role() == self.Atspi.Role.LABEL:
                labels.append(n.get_name())
            elif n.get_role() == self.Atspi.Role.TEXT:
                name = n.get_name()
                require(name not in fields, "Ambiguous field")
                fields[name] = self.Atspi.Text.get_text(n, 0, -1)
        return {"hasA11y": True, "fields": fields, "text": "\n".join(labels)}


def run():
    import gi
    from gi.repository import GLib

    _ = gi
    window = Window(int(sys.argv[1]), sys.argv[2])
    commands = {
        "act_semantic": window.act_semantic,
        "prepare": window.prepare,
        "commit": window.commit,
        "read": window.read,
    }
    context = GLib.MainContext.default()
    x11_fd = window.conn.fileno()
    next_sample = time.monotonic()

    while True:
        while context.pending():
            context.iteration(False)

        # On-demand ChangeGate sampling: ONLY active while a Tier 2 vision decision is in flight.
        if window.pending is not None:
            now = time.monotonic()
            if now >= next_sample:
                try:
                    window.observe()
                except Exception as error:
                    print(json.dumps({"interrupted": str(error)}), flush=True)
                    break
                next_sample = now + 0.05
            timeout = max(0.005, next_sample - time.monotonic())
        else:
            timeout = 0.25

        readable, _, _ = select.select([sys.stdin, x11_fd], [], [], timeout)

        if x11_fd in readable:
            try:
                window.guard(check_process=False)
            except Exception as error:
                print(json.dumps({"interrupted": str(error)}), flush=True)
                break

        if sys.stdin not in readable:
            continue

        line = sys.stdin.readline()
        if not line:
            break
        try:
            request = json.loads(line)
            command = commands[request.pop("command")]
            result = command(**request)
            if window.pending is not None:
                next_sample = time.monotonic() + 0.05
            print(json.dumps(result), flush=True)
        except Exception as error:
            print(json.dumps({"error": str(error)}), flush=True)
            break


if __name__ == "__main__":
    run()
