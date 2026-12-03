"""生成桌面快捷方式（直接写 .lnk 二进制，不走 COM）。

目标：C 端 OFD 阅读器 ofdedit.exe（Qt5 版），工作目录为 exe 所在目录。
用法：python tools/make_shortcut.py
"""
from __future__ import annotations

import ctypes
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = Path(r"D:\webstorm\trueofdEdit_Qt5\_qtsetup\build-debug\debug\ofdedit.exe")
NAME = "OFD 阅读器.lnk"


def volume_serial(path: Path) -> tuple[int, int]:
    """返回 (drive_type, serial)。资源管理器解析 LinkInfo 时要对得上卷。"""
    drive = str(path.drive) + "\\"
    serial = ctypes.c_ulong(0)
    ok = ctypes.windll.kernel32.GetVolumeInformationW(
        ctypes.c_wchar_p(drive), None, 0,
        ctypes.byref(serial), None, None, None, 0)
    dtype = ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(drive))
    return (dtype if ok else 3), (serial.value if ok else 0)


def desktop() -> Path:
    for p in (Path.home() / "Desktop", Path.home() / "OneDrive" / "Desktop"):
        if p.is_dir():
            return p
    raise SystemExit("找不到桌面目录")


def ustr(s: str) -> bytes:
    return struct.pack("<H", len(s)) + s.encode("utf-16-le")


def ans(b: bytes) -> bytes:
    return b + b"\x00"


def build() -> bytes:
    flags = 0x02 | 0x04 | 0x10 | 0x40 | 0x80   # LinkInfo/Name/WorkDir/Icon/Unicode

    head = struct.pack(
        "<I", 0x4C
    ) + bytes.fromhex("0114020000000000C000000000000046") + struct.pack(
        "<II", flags, 0x20
    ) + b"\x00" * 24 + struct.pack("<IIIHHII", 0, 0, 1, 0, 0, 0, 0)

    dtype, serial = volume_serial(APP)
    volume = struct.pack("<IIII", 17, dtype, serial, 0x10) + b"\x00"
    local = ans(str(APP).encode("mbcs"))
    suffix = b"\x00"
    hdr = 0x1C
    size = hdr + len(volume) + len(local) + len(suffix)
    linkinfo = struct.pack(
        "<IIIIIII", size, hdr, 1, hdr, hdr + len(volume), 0,
        hdr + len(volume) + len(local),
    ) + volume + local + suffix

    body = ustr("OFD 阅读器") + ustr(str(APP.parent)) + ustr(str(APP) + ",0")
    return head + linkinfo + body + struct.pack("<I", 0)


def main() -> None:
    if not APP.exists():
        raise SystemExit(f"找不到 C 端程序：{APP}")
    target = desktop() / NAME
    data = build()
    target.write_bytes(data)
    print(f"ok  {len(data)}B  -> {APP}")


if __name__ == "__main__":
    main()
