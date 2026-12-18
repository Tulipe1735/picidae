"""Read the displayed value via GNOME accessibility, independently of dispatch."""
import json
import sys

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi


def descendants(node):
    yield node
    for i in range(node.get_child_count()):
        yield from descendants(node.get_child_at_index(i))


desktop = Atspi.get_desktop(0)
apps = [desktop.get_child_at_index(i) for i in range(desktop.get_child_count())]
app, = [a for a in apps if a.get_name() == sys.argv[1]]
values = []
roles = {}
for node in descendants(app):
    if not node.get_state_set().contains(Atspi.StateType.SHOWING):
        continue
    if node.get_role_name() == ('editbar' if sys.argv[1] == 'mate-calc' else 'text'):
        values.append(Atspi.Text.get_text(node, 0, -1))
    if node.get_name() in ("7", "New", "Close Tab"):
        roles[node.get_name()] = node.get_role_name()
print(json.dumps({"text": values, "roles": roles}))
