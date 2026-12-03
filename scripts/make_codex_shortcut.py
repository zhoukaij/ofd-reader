"""生成「Codex - OFD 阅读器」桌面快捷方式（纯二进制写 .lnk，不走 COM）。

关键设计：外层用 cmd.exe /k 包住启动脚本。
如果 .lnk 直接指向 .cmd，脚本任何一行出错窗口都会瞬间关闭，用户只看到"打不开"。
/k 保证窗口一定留着，错误肉眼可见。

目标：C:\\Windows\\System32\\cmd.exe
参数：/k "C:\\Users\\admin\\.codex\\codex-xiyue.cmd"
工作目录：D:\\webstorm\\xiyue-agent

为什么手写二进制：本机安全策略禁止 WScript.Shell COM 实例化。
格式参考 tools/make_shortcut.py（同项目已验证可用）。

用法：python scripts/make_codex_shortcut.py
"""
from __future__ import annotations

import ctypes
import struct
from pathlib import Path

TARGET = Path(r"C:\Windows\System32\cmd.exe")
SCRIPT = Path(r"C:\Users\admin\.codex\codex-xiyue.cmd")
ARGS = f'/k "{SCRIPT}"'
WORKDIR = Path(r"D:\webstorm\xiyue-agent")
NAME = "Codex - OFD 阅读器.lnk"
ICON = r"%SystemRoot%\System32\cmd.exe,0"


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
    # HasLinkInfo | HasName | HasWorkingDir | HasArguments | HasIconLocation | IsUnicode
    flags = 0x02 | 0x04 | 0x10 | 0x20 | 0x40 | 0x80

    head = struct.pack(
        "<I", 0x4C
    ) + bytes.fromhex("0114020000000000C000000000000046") + struct.pack(
        "<II", flags, 0x20
    ) + b"\x00" * 24 + struct.pack("<IIIHHII", 0, 0, 1, 0, 0, 0, 0)

    dtype, serial = volume_serial(TARGET)
    volume = struct.pack("<IIII", 17, dtype, serial, 0x10) + b"\x00"
    local = ans(str(TARGET).encode("mbcs"))
    suffix = b"\x00"
    hdr = 0x1C
    size = hdr + len(volume) + len(local) + len(suffix)
    linkinfo = struct.pack(
        "<IIIIIII", size, hdr, 1, hdr, hdr + len(volume), 0,
        hdr + len(volume) + len(local),
    ) + volume + local + suffix

    # 字段顺序：Name(Description) -> WorkingDir -> Arguments -> IconLocation
    body = (
        ustr("在 xiyue-agent 项目目录启动 Codex CLI")
        + ustr(str(WORKDIR))
        + ustr(ARGS)
        + ustr(ICON)
    )
    return head + linkinfo + body + struct.pack("<I", 0)


def main() -> None:
    if not TARGET.exists():
        raise SystemExit(f"找不到 cmd.exe：{TARGET}")
    if not SCRIPT.exists():
        raise SystemExit(f"找不到启动脚本：{SCRIPT}")
    target = desktop() / NAME
    data = build()
    target.write_bytes(data)
    print(f"ok  {len(data)}B  target={TARGET}")
    print(f"    args={ARGS}")
    print(f"    desktop={target}")


if __name__ == "__main__":
    main()
