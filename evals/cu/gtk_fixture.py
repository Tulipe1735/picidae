"""Two native GTK windows with identical controls for isolated X11/AT-SPI experiments."""
import sys
from pathlib import Path
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk

blink = "--blink" in sys.argv[1:]
windows = []

for title in (["CU Typist"] if "--typist-only" in sys.argv else ["CU Target", "CU Typist"]):
    win = Gtk.Window(title=title)
    win.set_default_size(350, 150)
    windows.append(win)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10, margin=12)
    win.add(box)
    entry = Gtk.Entry(placeholder_text="Title")
    entry.get_accessible().set_name("Title")
    box.add(entry)
    button = Gtk.Button(label="Preview")
    box.add(button)
    footer = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
    result = Gtk.Label(label="Waiting")
    footer.pack_start(result, False, False, 0)
    if blink and title == "CU Target":
        # Tiny corner indicator toggling every 120ms to test ChangeGate noise immunity (no cairo needed).
        dot = Gtk.Label(label="●")
        state = {"on": True}

        def tick(widget=dot, s=state):
            s["on"] = not s["on"]
            widget.set_text("●" if s["on"] else " ")
            return True

        footer.pack_end(dot, False, False, 0)
        GLib.timeout_add(120, tick)
    box.add(footer)
    button.connect("clicked", lambda _, r=result, e=entry: r.set_text("Ready " + e.get_text()))
    if title == "CU Typist":
        entry.connect("changed", lambda field: (Path.home() / "typed").write_text(field.get_text()))
        button.connect("clicked", lambda _: (Path.home() / "misclick").touch())
    win.show_all()
    entry.grab_focus()

Gtk.main()
