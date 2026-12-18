import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont
from Xlib import X, display

conn = display.Display()
root = conn.screen().root
if len(sys.argv) == 3 and sys.argv[1] == "--origin":
    origin = root.translate_coords(conn.create_resource_object("window", int(sys.argv[2])), 0, 0)
    print(origin.x, origin.y)
    sys.exit()
g = root.get_geometry()
raw = root.get_image(0, 0, g.width, g.height, X.ZPixmap, 0xFFFFFFFF)
image = Image.frombytes("RGB", (g.width, g.height), raw.data, "raw", "BGRX")
if len(sys.argv) == 1:
    image.save(sys.stdout.buffer, "PNG")
else:
    # Match only the visible status strip, without querying any game state.
    wid = int(subprocess.check_output(["xdotool", "search", "--onlyvisible", "--name", "^Workspace$"]))
    origin = root.translate_coords(conn.create_resource_object("window", wid), 0, 0)
    x, y = origin.x, origin.y + 347
    actual = image.crop((x, y, x + 560, y + 36))
    expected = Image.new("RGB", actual.size, "#f4f6fa")
    font = ImageFont.truetype("DejaVuSans.ttf", 20)
    ImageDraw.Draw(expected).text((280, 18), sys.argv[1], font=font, fill="#14223c", anchor="mm")
    print(sys.argv[1] if expected.tobytes() == actual.tobytes() else "[no match]", end="")
