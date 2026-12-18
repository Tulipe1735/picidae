"""Record every typist FocusOut and timestamp target FocusIn independently of Node."""
import ctypes as c
import sys
import time

# Block in XNextEvent and timestamp before decoding. Node hrtime uses the same
# Linux CLOCK_MONOTONIC clock. XEvent is a union padded to 24 longs.
x = c.CDLL("libX11.so.6")
x.XOpenDisplay.restype = c.c_void_p
display = c.c_void_p(x.XOpenDisplay(None))
assert display
human, target = map(int, sys.argv[1:])
for window in (human, target):
    x.XSelectInput(display, window, 1 << 21)  # FocusChangeMask
x.XSync(display, False)
event = (c.c_long * 24)()
print("ready", flush=True)
while True:
    x.XNextEvent(display, c.byref(event))
    stamp = time.monotonic_ns()
    kind = c.c_int.from_buffer(event).value
    window = event[4]  # XAnyEvent.window
    if (kind, window) == (10, human) or (kind, window) == (9, target):
        print("loss" if kind == 10 else "activation", stamp, flush=True)
