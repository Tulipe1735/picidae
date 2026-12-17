"""Window-local input only. Validation also runs on non-Windows test hosts."""
import ctypes as ct
from ctypes import wintypes as w
import sys


class InvalidInput(ValueError):
    pass


if sys.platform == "win32":
    user = ct.WinDLL("user32", use_last_error=True)
    user.GetCursorPos.argtypes = [ct.POINTER(w.POINT)]
    user.GetWindowRect.argtypes = user.GetClientRect.argtypes = [w.HWND, ct.POINTER(w.RECT)]
    user.ScreenToClient.argtypes = user.ClientToScreen.argtypes = [w.HWND, ct.POINTER(w.POINT)]
    user.ChildWindowFromPointEx.argtypes = [w.HWND, w.POINT, w.UINT]
    user.ChildWindowFromPointEx.restype = w.HWND
    user.GetWindowThreadProcessId.argtypes = [w.HWND, ct.POINTER(w.DWORD)]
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


def send_click(hwnd, x, y):
    left, top, _, _ = window_rect(hwnd)
    point = w.POINT(left + x, top + y)
    check(user.ScreenToClient(hwnd, ct.byref(point)))
    child, cx, cy = resolve_child_window(hwnd, point.x, point.y)
    if max(cx, cy) > 32767:
        raise InvalidInput("Client coordinates out of range")
    coords = cx | (cy << 16)
    post(child, 0x0201, 1, coords)  # WM_LBUTTONDOWN, MK_LBUTTON
    post(child, 0x0202, 0, coords)  # WM_LBUTTONUP
    return child


def send_text(hwnd, x, y, text):
    if not isinstance(text, str) or any(not 32 <= ord(c) <= 126 for c in text):
        raise InvalidInput("Unmappable character in Win32 fill")
    child = send_click(hwnd, x, y)
    post(child, 0x00B1, 0, -1)  # EM_SETSEL
    post(child, 0x0102, 8, 1)   # WM_CHAR, Backspace
    for char in text:
        post(child, 0x0102, ord(char), 1)
