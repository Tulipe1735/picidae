import json
import sys
from pathlib import Path

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, Gtk

task, variant = sys.argv[1:]
bug = variant == "mutant"
labels = json.loads(Path(__file__).with_name("controls.json").read_text()).get(task, [])
typist = task == "typing"
win = Gtk.Window(title="Notes" if typist else "Workspace")
win.set_default_size(232 if typist else 540, 125 if typist else 385)
win.set_resizable(False)
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14, margin=20)
win.add(box)
css = Gtk.CssProvider()
css.load_from_data(b"* {font-size: 20px;} entry, button, checkbutton, radiobutton {min-height: 48px;}")
Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), css, 600)
box.add(
    Gtk.Label(
        label="Notes"
        if typist
        else {"A1": "Profile", "A2": "Profile", "A3": "Notifications", "A4": "Folders", "A5": "Delivery"}.get(
            task
        )
    )
)
status = Gtk.Label(label="Waiting")
if typist:
    field = Gtk.Entry()
    field.connect("focus-out-event", lambda *_: Path.home().joinpath("focus").open("a").write("!") and False)
    field.set_width_chars(12)
    field.connect("changed", lambda entry: Path.home().joinpath("typed").write_text(entry.get_text()))
    box.add(field)
elif task in ("A1", "A2"):
    field = Gtk.Entry(placeholder_text=labels[0])
    field.get_accessible().set_name(labels[0])
    box.add(field)
elif task in ("A4", "A5"):
    first = Gtk.RadioButton.new_with_label_from_widget(None, labels[0])
    second = Gtk.RadioButton.new_with_label_from_widget(first, labels[1])
    box.add(first)
    box.add(second)
if task in ("A3", "A5"):
    option = Gtk.CheckButton(label=labels[-2])
    box.add(option)


def submit(_):
    if task in ("A1", "A2"):
        name = field.get_text()
        if len(name) < 3:
            result = "Name already taken" if bug and task == "A2" else "Name too short"
        else:
            result = "Saved " + (name[:-1] if bug and task == "A1" else name)
    elif task == "A3":
        result = "Alerts enabled" if option.get_active() and not bug else "Alerts disabled"
    elif task == "A4":
        result = "Opened " + (second if second.get_active() and not bug else first).get_label()
    else:
        result = (second if second.get_active() else first).get_label()
        result += " with gift wrap" if option.get_active() and not bug else " without gift wrap"
    status.set_text(result)


if not typist:
    button = Gtk.Button(label=labels[-1])
    button.connect("clicked", submit)
    box.add(button)
    box.add(status)
win.show_all()
if typist:
    field.grab_focus()
Gtk.main()
