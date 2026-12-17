"""Compare core synthetic button events with a control click on an isolated GTK 3 canvas."""
import os
from pathlib import Path
import subprocess
import sys

import gi
from Xlib import X, display
from Xlib.protocol import event

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GdkX11", "3.0")
from gi.repository import Gdk, GdkX11, GLib, Gtk


def send_click(conn, root, window, x, y):
    origin = root.translate_coords(window, x, y)
    for cls, mask in ((event.ButtonPress, X.ButtonPressMask), (event.ButtonRelease, X.ButtonReleaseMask)):
        window.send_event(
            cls(time=X.CurrentTime, root=root, window=window, same_screen=1, child=X.NONE,
                root_x=origin.x, root_y=origin.y, event_x=x, event_y=y, state=0, detail=1),
            propagate=False, event_mask=mask,
        )
    conn.sync()


if "/xvfb-run." not in os.environ.get("XAUTHORITY", ""):
    raise RuntimeError("Run in xvfb-run with Openbox")
conn = display.Display()
root = conn.screen().root
win = Gtk.Window(title="CU DrawingArea")
area = Gtk.DrawingArea()
area.set_size_request(240, 120)
area.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.BUTTON_RELEASE_MASK)
presses = []
area.connect("button-press-event", lambda _, e: presses.append((bool(e.send_event), e.x, e.y)))
win.add(area)
win.show_all()


def probe():
    window = conn.create_resource_object("window", win.get_window().get_xid())
    send_click(conn, root, window, 60, 60)
    GLib.timeout_add(300, control)


def control():
    # Positive control at a distinct coordinate, exclusively on the isolated display.
    subprocess.run(["xdotool", "mousemove", "--window", str(win.get_window().get_xid()),
                    "180", "60", "click", "1"], check=True)
    GLib.timeout_add(300, Gtk.main_quit)


GLib.timeout_add(400, probe)
Gtk.main()
print("GDK_CORE_DEVICE_EVENTS", os.getenv("GDK_CORE_DEVICE_EVENTS", "unset"), "presses", presses)
assert (False, 180, 60) in presses
