"""Final mid-flip capture: click demo (auto GotoPage(0) sweep from last page) and take 4 rapid shots."""
from __future__ import annotations

import ctypes
import os
import sys
import time

import click as clickmod
import screen_shot


def alive() -> bool:
    k32 = ctypes.windll.kernel32
    import ctypes.wintypes as wt

    class PE32W(ctypes.Structure):
        _fields_ = [("dwSize", wt.DWORD), ("cntUsage", wt.DWORD),
                    ("th32ProcessID", wt.DWORD),
                    ("th32DefaultHeapID", ctypes.POINTER(wt.ULONG)),
                    ("th32ModuleID", wt.DWORD), ("cntThreads", wt.DWORD),
                    ("th32ParentProcessID", wt.DWORD), ("pcPriClassBase", wt.LONG),
                    ("dwFlags", wt.DWORD), ("szExeFile", wt.WCHAR * 260)]

    k32.CreateToolhelp32Snapshot.restype = wt.HANDLE
    h = k32.CreateToolhelp32Snapshot(2, 0)
    e = PE32W(); e.dwSize = ctypes.sizeof(PE32W)
    ok = k32.Process32FirstW(h, ctypes.byref(e)); found = False
    while ok:
        if e.szExeFile.lower().startswith("ofdedit"):
            found = True; break
        ok = k32.Process32NextW(h, ctypes.byref(e))
    k32.CloseHandle(h)
    return found


if __name__ == "__main__":
    outdir = r"D:\webstorm\xiyue-agent\_rd"
    clickmod.click(625, 141, "中威版式编辑软件")
    for i in range(4):
        screen_shot.shot(os.path.join(outdir, f"flipv{i}.bmp"))
        print(f"alive={alive()} i={i}")
