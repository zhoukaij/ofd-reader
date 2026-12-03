"""纯标准库鼠标点击（Windows user32），用于 C 端回归自动化。"""
from __future__ import annotations

import ctypes
import sys
import time
from ctypes import wintypes


def focus(title: str) -> None:
    # 统一走 screen_shot 的增强版聚焦（ALT 技巧绕前台锁 + 可见窗口过滤）
    import screen_shot
    screen_shot.focus(title)


def click(x: int, y: int, title: str | None = None) -> None:
    if title:
        focus(title)
    u32 = ctypes.windll.user32
    u32.SetCursorPos(int(x), int(y))
    time.sleep(0.15)
    u32.mouse_event(0x0002, 0, 0, 0, 0)  # LEFTDOWN
    time.sleep(0.08)
    u32.mouse_event(0x0004, 0, 0, 0, 0)  # LEFTUP
    print(f"click {x},{y}")


if __name__ == "__main__":
    click(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3] if len(sys.argv) > 3 else None)
    if len(sys.argv) > 4:
        import screen_shot
        time.sleep(float(sys.argv[5]) if len(sys.argv) > 5 else 0.25)
        screen_shot.shot(sys.argv[4])
