"""Window-local input only. Validation also runs on non-Windows test hosts."""
import ctypes as ct
from ctypes import wintypes as w
import sys


class InvalidInput(ValueError):
    pass


user = None
if sys.platform == "win32":
    user = ct.WinDLL("user32", use_last_error=True)
    user.GetCursorPos.argtypes = [ct.POINTER(w.POINT)]
    user.GetWindowRect.argtypes = user.GetClientRect.argtypes = [w.HWND, ct.POINTER(w.RECT)]
    user.ScreenToClient.argtypes = user.ClientToScreen.argtypes = [w.HWND, ct.POINTER(w.POINT)]
    user.ChildWindowFromPointEx.argtypes = [w.HWND, w.POINT, w.UINT]
    user.ChildWindowFromPointEx.restype = w.HWND
    user.GetWindowThreadProcessId.argtypes = [w.HWND, ct.POINTER(w.DWORD)]
    user.IsWindowUnicode.argtypes = [w.HWND]
    user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]


def check(ok):
    if not ok:
        raise ct.WinError(ct.get_last_error())
    return ok


def window_rect(hwnd):
    rect = w.RECT()
    check(user.GetWindowRect(hwnd, ct.byref(rect)))
    return [rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top]


def owner(hwnd):
    pid = w.DWORD()
    check(user.GetWindowThreadProcessId(hwnd, ct.byref(pid)))
    return pid.value


def snapshot_pointer():
    point = w.POINT()
    check(user.GetCursorPos(ct.byref(point)))
    return point.x, point.y


def resolve_child_window(hwnd, client_x, client_y):
    pid = owner(hwnd)
    point = w.POINT(client_x, client_y)
    while True:
        rect = w.RECT()
        check(user.GetClientRect(hwnd, ct.byref(rect)))
        if not (0 <= point.x < rect.right and 0 <= point.y < rect.bottom):
            raise InvalidInput("Outside client area")
        child = check(user.ChildWindowFromPointEx(hwnd, point, 1 | 2))  # skip hidden and disabled
        if child == hwnd:
            return hwnd, point.x, point.y
        if owner(child) != pid:
            raise InvalidInput("Foreign child window")
        check(user.ClientToScreen(hwnd, ct.byref(point)))
        check(user.ScreenToClient(child, ct.byref(point)))
        hwnd = child


def post(hwnd, message, key, data):
    check(user.PostMessageW(hwnd, message, key, data))


def send_click(hwnd, x, y, require_unicode=False):
    left, top, _, _ = window_rect(hwnd)
    point = w.POINT(left + x, top + y)
    check(user.ScreenToClient(hwnd, ct.byref(point)))
    child, cx, cy = resolve_child_window(hwnd, point.x, point.y)
    if max(cx, cy) > 32767:
        raise InvalidInput("Client coordinates out of range")
    if require_unicode and not user.IsWindowUnicode(child):
        raise InvalidInput("Unicode fill requires a Unicode child window")
    coords = cx | (cy << 16)
    post(child, 0x0201, 1, coords)  # WM_LBUTTONDOWN, MK_LBUTTON
    post(child, 0x0202, 0, coords)  # WM_LBUTTONUP
    return child


def send_text(hwnd, x, y, text):
    # WM_CHAR accepts one UTF-16 code unit. Reject C0/C1, DEL, surrogates
    # and supplementary characters before posting any events.
    if not isinstance(text, str) or any(ord(c) < 32 or 127 <= ord(c) <= 159 or
                                        0xD800 <= ord(c) <= 0xDFFF or ord(c) > 0xFFFF for c in text):
        raise InvalidInput("Unmappable character in Win32 fill")
    if text.isascii():
        child = send_click(hwnd, x, y)
    else:
        if user is None:
            raise InvalidInput("Unicode fill requires Win32")
        child = send_click(hwnd, x, y, require_unicode=True)
    post(child, 0x00B1, 0, -1)  # EM_SETSEL
    post(child, 0x0102, 8, 1)   # WM_CHAR, Backspace
    for char in text:
        post(child, 0x0102, ord(char), 1)
