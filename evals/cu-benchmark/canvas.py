import json
import os
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from Xlib import X, Xatom, display

task, variant = sys.argv[1:]
palette = task.startswith("B")
title = "Quick actions" if palette else "Workspace"
width, height = 560, 110 if palette else 550
conn = display.Display()
screen = conn.screen()
win = screen.root.create_window(
    0,
    0,
    width,
    height,
    0,
    screen.root_depth,
    background_pixel=screen.white_pixel,
    event_mask=X.ExposureMask | X.ButtonPressMask,
)
win.set_wm_name(title)
win.change_property(conn.intern_atom("_NET_WM_NAME"), conn.intern_atom("UTF8_STRING"), 8, title.encode())
win.change_property(conn.intern_atom("_NET_WM_PID"), Xatom.CARDINAL, 32, [os.getpid()])
gc = win.create_gc()
font = ImageFont.truetype("DejaVuSans.ttf", 20)
labels = json.loads(Path(__file__).with_name("controls.json").read_text())[task[0]]
if not palette:
    game = subprocess.Popen(
        ["node", str(Path(__file__).with_name("game.mjs")), task, variant],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    state = json.loads(game.stdout.readline())


def button(x, y, w, text):
    buttons[text] = (x, y, x + w, y + 54)
    pen.rounded_rectangle(buttons[text], 8, fill="#214b89")
    pen.text((x + w // 2, y + 27), text, font=font, fill="white", anchor="mm")


def draw():
    global pen, buttons
    buttons = {}
    image = Image.new("RGB", (width, height), "#f4f6fa")
    pen = ImageDraw.Draw(image)
    if palette:
        for i, text in enumerate(labels[-3:]):
            button(14 + i * 181, 26, 170, text)
    else:
        size = 80 if state["zoom"] else 64
        for y in range(4):
            for x in range(4):
                v = state["board"][x][y]
                a, b = 280 + (x - 2) * size, 182 + (y - 2) * size
                pen.rounded_rectangle(
                    (a, b, a + size - 4, b + size - 4),
                    7,
                    fill={0: "#d6dce7", 2: "#f8e4ce", 4: "#ffc476"}.get(v, "#fa825c"),
                )
                if v:
                    pen.text((a + size // 2, b + size // 2), str(v), font=font, fill="#14223c", anchor="mm")
        pen.text((280, 365), state["status"], font=font, fill="#14223c", anchor="mm")
        for i, text in enumerate(labels[:4]):
            button(12 + 136 * i, 397, 126, text)
        for i, text in enumerate(labels[4:7]):
            button(12 + 181 * i, 468, 170, text)
        if state["modal"]:
            buttons.clear()
            pen.rounded_rectangle((70, 90, 490, 285), 12, fill="white", outline="#14223c", width=2)
            pen.text((280, 142), "Reset board and score?", font=font, fill="#14223c", anchor="mm")
            button(108, 190, 160, labels[7])
            button(292, 190, 160, labels[8])
    win.put_pil_image(gc, 0, 0, image)
    conn.sync()


win.map()
while True:
    event = conn.next_event()
    if event.type == X.Expose:
        draw()
    elif event.type == X.ButtonPress and event.detail == 1:
        for text, (l, t, r, b) in buttons.items():
            if l <= event.event_x <= r and t <= event.event_y <= b:
                if palette:
                    print(text, flush=True)
                else:
                    print(text, file=game.stdin, flush=True)
                    state = json.loads(game.stdout.readline())
                    draw()
                break
