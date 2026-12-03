"""Dump all visible top-level window titles to diagnose focus targeting."""
from __future__ import annotations

import ctypes
import sys
from ctypes import wintypes


def dump(path: str, keyword: str) -> None:
    u32 = ctypes.windll.user32
    out = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, _):
        n = u32.GetWindowTextLengthW(hwnd)
        if n:
            buf = ctypes.create_unicode_buffer(n + 1)
            u32.GetWindowTextW(hwnd, buf, n + 1)
            t = buf.value
            vis = u32.IsWindowVisible(hwnd)
            if vis or keyword in t:
                r = wintypes.RECT()
                u32.GetWindowRect(hwnd, ctypes.byref(r))
                out.append(f"vis={vis} hwnd={hwnd} rect=({r.left},{r.top},{r.right},{r.bottom}) title={t!r}")
        return True

    u32.EnumWindows(cb, 0)
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(out))
    print("N=", len(out))


if __name__ == "__main__":
    dump(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "")
