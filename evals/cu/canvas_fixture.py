"""A core X11 client with drawn controls and no accessibility toolkit."""
import json
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from Xlib import X, XK, Xatom, display


conn = display.Display()
screen = conn.screen()
width, height = 400, 192
window = screen.root.create_window(
    0, 0, width, height, 0, screen.root_depth,
    background_pixel=screen.white_pixel,
    event_mask=X.ExposureMask | X.StructureNotifyMask | X.ButtonPressMask | X.KeyPressMask,
)
window.set_wm_name("CU Canvas")
window.change_property(conn.intern_atom("_NET_WM_NAME"), conn.intern_atom("UTF8_STRING"), 8, b"CU Canvas")
window.change_property(conn.intern_atom("_NET_WM_PID"), Xatom.CARDINAL, 32, [os.getpid()])
gc = window.create_gc()
try:
    font = ImageFont.truetype("DejaVuSans.ttf", 18)
except (ImportError, OSError):
    font = None

title = ""
status = "Waiting"
active = selected = False
state_path = Path.home() / "canvas_state.json"


def save_state():
    tmp = state_path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"fields": {"Title": title}, "text": status}))
    tmp.replace(state_path)


def draw():
    image = Image.new("RGB", (width, height), "white")
    pen = ImageDraw.Draw(image)

    def label(x, y, text, color="#142239"):
        if font:
            pen.text((x, y), text, font=font, fill=color, anchor="lt")
        elif text:
            mask = Image.new("L", (6 * len(text), 11))
            ImageDraw.Draw(mask).text((0, 0), text, fill=255, font=ImageFont.load_default())
            image.paste(color, (x, y - 3), mask.resize((mask.width * 2, 22), Image.Resampling.NEAREST))

    label(20, 10, "Title")
    pen.rectangle((20, 36, width - 20, 80), fill="#eef6ff" if active else "white",
                  outline="#185ebe" if active else "#475569", width=3 if active else 2)
    label(32, 50, title)
    pen.rounded_rectangle((20, 92, width - 20, 134), radius=6, fill="#174b99")
    label(width // 2 - 39, 105, "Preview", "white")
    if status != "Waiting":
        pen.rectangle((20, 144, width - 20, 177), fill="#cbf5de")
    label(28, 153, status)
    window.put_pil_image(gc, 0, 0, image)
    conn.flush()


save_state()
window.map()
while True:
    event = conn.next_event()
    if event.type == X.ConfigureNotify:
        width, height = event.width, event.height
    elif event.type == X.ButtonPress and event.detail == 1:
        x, y = event.event_x, event.event_y
        selected = False
        active = 20 <= x <= width - 20 and 36 <= y <= 80
        if 20 <= x <= width - 20 and 92 <= y <= 134:
            status = "Ready " + title
        save_state()
    elif event.type == X.KeyPress and active:
        symbol = conn.keycode_to_keysym(event.detail, int(bool(event.state & X.ShiftMask)))
        if event.state & X.ControlMask and symbol == ord('a'):
            selected = True
        elif symbol == XK.XK_BackSpace:
            title = "" if selected else title[:-1]
            selected = False
        elif 32 <= symbol <= 126:
            title = ("" if selected else title) + chr(symbol)
            selected = False
        save_state()
    elif event.type != X.Expose:
        continue
    draw()
