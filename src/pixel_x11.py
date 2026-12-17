"""Core X11 synthetic events addressed only to the bound window or its descendants."""
from Xlib import X, XK
from Xlib.protocol import event


class InvalidInput(ValueError):
    """The entire fill was rejected before sending any events."""


def resolve_subwindow(conn, root, window, x, y):
    origin = root.translate_coords(window, x, y)
    while True:
        for child in reversed(window.query_tree().children):
            if child.get_attributes().map_state != X.IsViewable:
                continue
            geo = child.get_geometry()
            cx, cy = x - geo.x - geo.border_width, y - geo.y - geo.border_width
            if 0 <= cx < geo.width and 0 <= cy < geo.height:
                window, x, y = child, cx, cy
                break
        else:
            return window, x, y, origin.x, origin.y


def snapshot_pointer(root):
    pointer = root.query_pointer()
    return pointer.root_x, pointer.root_y


def map_character(conn, char):
    # Printable ASCII keysyms are their code points. Only group 1, levels 1/2.
    if ' ' <= char <= '~':
        symbol = ord(char)
        code = conn.keysym_to_keycode(symbol)
        if code:
            for level, state in enumerate((0, X.ShiftMask)):
                if conn.keycode_to_keysym(code, level) == symbol:
                    return code, state
    raise InvalidInput("Unmappable character for X11 printable ASCII input")


def send_click(conn, root, window, x, y, button=1):
    target, tx, ty, rx, ry = resolve_subwindow(conn, root, window, x, y)
    position = dict(window=target, root=root, child=X.NONE, time=X.CurrentTime,
                    root_x=rx, root_y=ry, event_x=tx, event_y=ty, same_screen=1)
    target.send_event(event.ButtonPress(detail=button, state=0, **position),
                      event_mask=X.ButtonPressMask, propagate=False)
    target.send_event(event.ButtonRelease(detail=button, state=X.Button1Mask << (button - 1), **position),
                      event_mask=X.ButtonReleaseMask, propagate=False)
    conn.sync()
    return position


def send_text(conn, root, window, x, y, text):
    if not isinstance(text, str):
        raise InvalidInput("Missing field value")
    keys = [map_character(conn, char) for char in text]
    # Replace the contents of a focused, single-line field, including for empty fills.
    select, state = map_character(conn, 'a')
    erase = conn.keysym_to_keycode(XK.XK_BackSpace)
    if state or not erase or conn.keycode_to_keysym(erase, 0) != XK.XK_BackSpace:
        raise InvalidInput("Cannot map X11 field replacement keys")
    position = send_click(conn, root, window, x, y)
    target = position["window"]
    for code, state in [(select, X.ControlMask), (erase, 0), *keys]:
        target.send_event(event.KeyPress(detail=code, state=state, **position),
                          event_mask=X.KeyPressMask, propagate=False)
        target.send_event(event.KeyRelease(detail=code, state=state, **position),
                          event_mask=X.KeyReleaseMask, propagate=False)
    conn.sync()
