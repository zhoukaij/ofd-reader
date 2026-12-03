"""Click demo button, then burst-shoot with liveness checks.
Usage: python demo_watch.py <click_x> <click_y> <window_title> <outdir> <n_shots>
"""
from __future__ import annotations

import ctypes
import os
import sys
import time

import click as clickmod  # same dir
import screen_shot


def alive() -> bool:
    k32 = ctypes.windll.kernel32
    # ofdedit.exe liveness via toolhelp snapshot name scan
    import ctypes.wintypes as wt

    class PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [
            ("dwSize", wt.DWORD), ("cntUsage", wt.DWORD),
            ("th32ProcessID", wt.DWORD),
            ("th32DefaultHeapID", ctypes.POINTER(wt.ULONG)),
            ("th32ModuleID", wt.DWORD), ("cntThreads", wt.DWORD),
            ("th32ParentProcessID", wt.DWORD), ("pcPriClassBase", wt.LONG),
            ("dwFlags", wt.DWORD), ("szExeFile", wt.WCHAR * 260),
        ]

    k32.CreateToolhelp32Snapshot.restype = wt.HANDLE
    h = k32.CreateToolhelp32Snapshot(2, 0)  # TH32CS_SNAPPROCESS
    entry = PROCESSENTRY32W()
    entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
    ok = k32.Process32FirstW(h, ctypes.byref(entry))
    found = False
    while ok:
        if entry.szExeFile.lower().startswith("ofdedit"):
            found = True
            break
        ok = k32.Process32NextW(h, ctypes.byref(entry))
    k32.CloseHandle(h)
    return found


if __name__ == "__main__":
    x, y = int(sys.argv[1]), int(sys.argv[2])
    title = sys.argv[3]
    outdir = sys.argv[4]
    n = int(sys.argv[5]) if len(sys.argv) > 5 else 8
    clickmod.click(x, y, title)
    for i in range(n):
        p = os.path.join(outdir, f"watch{i}.bmp")
        screen_shot.shot(p)
        print(f"alive={alive()} shot={i}")
    print(f"alive_end={alive()}")
