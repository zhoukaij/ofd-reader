"""Launch ofdedit, run flip+idle sequence, capture exit code when it dies."""
from __future__ import annotations

import subprocess
import sys
import time

import click as clickmod
import screen_shot


def main() -> None:
    exe = r"D:\webstorm\trueofdEdit_Qt5\_qtsetup\build-debug\debug\ofdedit.exe"
    proc = subprocess.Popen([exe, r"D:\webstorm\_test.ofd"])
    print(f"pid={proc.pid}")
    time.sleep(16)
    clickmod.click(595, 141, "中威版式编辑软件")   # 下一页/尾页（触发一次 GotoPage+overlay）
    time.sleep(5)
    clickmod.click(625, 141, "中威版式编辑软件")   # 下一页/演示区
    print("clicks done")
    try:
        code = proc.wait(timeout=240)
        print(f"EXITED code={code} (0x{code & 0xFFFFFFFF:08X})")
    except subprocess.TimeoutExpired:
        print("STILL ALIVE after 240s")
        proc.kill()


if __name__ == "__main__":
    main()
