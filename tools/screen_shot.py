"""纯标准库抓屏（Windows GDI），用于 C 端回归截图。"""
from __future__ import annotations

import ctypes
import struct
import sys
from ctypes import wintypes
from pathlib import Path


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD), ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG), ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD), ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD), ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG), ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


def focus(title: str) -> None:
    u32 = ctypes.windll.user32
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, _):
        if u32.IsWindowVisible(hwnd) and u32.GetWindowTextLengthW(hwnd):
            n = u32.GetWindowTextLengthW(hwnd)
            buf = ctypes.create_unicode_buffer(n + 1)
            u32.GetWindowTextW(hwnd, buf, n + 1)
            if title in buf.value:
                found.append(hwnd)   # 最小化窗口 rect 很小，不按尺寸过滤，找到后统一最大化
        return True

    u32.EnumWindows(cb, 0)
    if found:
        hwnd = found[0]
        u32.ShowWindow(hwnd, 3)  # SW_MAXIMIZE
        # ALT 键技巧绕过 Windows 前台锁，否则 SetForegroundWindow 会被静默忽略
        u32.keybd_event(0x12, 0, 0, 0)
        u32.SetForegroundWindow(hwnd)
        u32.keybd_event(0x12, 0, 2, 0)
        u32.BringWindowToTop(hwnd)
        ctypes.windll.kernel32.Sleep(600)
        fg = u32.GetForegroundWindow()
        print(f"focus {hwnd} fg_ok={fg == hwnd}")


def shot(path: str, title: str | None = None) -> None:
    if title:
        focus(title)
    u32, g32 = ctypes.windll.user32, ctypes.windll.gdi32
    w, h = u32.GetSystemMetrics(0), u32.GetSystemMetrics(1)
    hdc = u32.GetDC(0)
    mem = g32.CreateCompatibleDC(hdc)
    bmp = g32.CreateCompatibleBitmap(hdc, w, h)
    g32.SelectObject(mem, bmp)
    g32.BitBlt(mem, 0, 0, w, h, hdc, 0, 0, 0x00CC0020)  # SRCCOPY

    bi = BITMAPINFOHEADER()
    bi.biSize = ctypes.sizeof(BITMAPINFOHEADER)
    bi.biWidth, bi.biHeight = w, h
    bi.biPlanes, bi.biBitCount, bi.biCompression = 1, 32, 0
    stride = ((w * 32 + 31) // 32) * 4
    bi.biSizeImage = stride * h
    buf = ctypes.create_string_buffer(bi.biSizeImage)
    g32.GetDIBits(mem, bmp, 0, h, buf, ctypes.byref(bi), 0)

    file_header = struct.pack("<2sIHHI", b"BM", 54 + bi.biSizeImage, 0, 0, 54)
    info_header = struct.pack(
        "<IiiHHIIiiII", bi.biSize, bi.biWidth, bi.biHeight, bi.biPlanes,
        bi.biBitCount, bi.biCompression, bi.biSizeImage, bi.biXPelsPerMeter,
        bi.biYPelsPerMeter, bi.biClrUsed, bi.biClrImportant,
    )
    Path(path).write_bytes(file_header + info_header + buf.raw)

    g32.DeleteObject(bmp)
    g32.DeleteDC(mem)
    u32.ReleaseDC(0, hdc)
    print(f"shot {w}x{h} -> {path}")


if __name__ == "__main__":
    shot(sys.argv[1] if len(sys.argv) > 1 else "screen.bmp",
         sys.argv[2] if len(sys.argv) > 2 else None)
