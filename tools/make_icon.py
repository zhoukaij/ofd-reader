"""生成 OFD 阅读器图标：纯标准库写 PNG，再包成 ICO。

不依赖 Pillow / GDI，4 倍超采样后降采样，边缘干净。
产物：static/ofd-reader.png、static/ofd-reader.ico
"""
from __future__ import annotations

import struct
import zlib
from pathlib import Path

N = 256          # 输出边长
SS = 4           # 超采样倍数
W = N * SS

PAPER = (251, 248, 240)
EDGE = (203, 190, 156)
FOLD = (232, 222, 196)
RED = (179, 58, 51)
INK = (156, 148, 132)
SEAL = (192, 57, 43)

# 画布：RGBA float，初始全透明
buf = [[0.0, 0.0, 0.0, 0.0] for _ in range(W * W)]


def put(x: int, y: int, color, a: float = 1.0) -> None:
    if a <= 0 or x < 0 or y < 0 or x >= W or y >= W:
        return
    i = y * W + x
    px = buf[i]
    da = px[3] / 255.0
    na = a + da * (1 - a)
    if na <= 0:
        return
    for k in range(3):
        px[k] = (color[k] * a + px[k] * da * (1 - a)) / na
    px[3] = na * 255.0


def rect(x0, y0, x1, y1, color) -> None:
    x0, y0, x1, y1 = (int(round(v * SS)) for v in (x0, y0, x1, y1))
    for y in range(max(0, y0), min(W, y1)):
        for x in range(max(0, x0), min(W, x1)):
            put(x, y, color)


def tri(p1, p2, p3, color) -> None:
    pts = [(p[0] * SS, p[1] * SS) for p in (p1, p2, p3)]
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    x0, x1 = int(min(xs)), int(max(xs)) + 1
    y0, y1 = int(min(ys)), int(max(ys)) + 1
    (ax, ay), (bx, by), (cx, cy) = pts

    def side(px, py, qx, qy, rx, ry):
        return (qx - px) * (ry - py) - (qy - py) * (rx - px)

    d1 = side(ax, ay, bx, by, x0, y0)
    for y in range(max(0, y0), min(W, y1)):
        for x in range(max(0, x0), min(W, x1)):
            s1 = side(ax, ay, bx, by, x, y)
            s2 = side(bx, by, cx, cy, x, y)
            s3 = side(cx, cy, ax, ay, x, y)
            if (s1 >= 0 and s2 >= 0 and s3 >= 0) or (s1 <= 0 and s2 <= 0 and s3 <= 0):
                put(x, y, color)


def ring(cx, cy, r, width, color) -> None:
    R = r * SS
    inner = (r - width / 2) * SS
    outer = (r + width / 2) * SS
    x0, x1 = int((cx * SS - outer - 1)), int((cx * SS + outer + 1))
    y0, y1 = int((cy * SS - outer - 1)), int((cy * SS + outer + 1))
    for y in range(max(0, y0), min(W, y1)):
        dy = y + 0.5 - cy * SS
        for x in range(max(0, x0), min(W, x1)):
            dx = x + 0.5 - cx * SS
            d = (dx * dx + dy * dy) ** 0.5
            if inner <= d <= outer:
                # 边缘 1px 软过渡
                a = min(1.0, min(outer - d, d - inner) / SS + 0.25)
                put(x, y, color, max(0.0, min(1.0, a)))


# 纸页
rect(42, 24, 214, 232, EDGE)
rect(44, 26, 212, 230, PAPER)
# 右上折角
tri((212, 26), (212, 66), (172, 26), FOLD)
tri((212, 66), (212, 64), (174, 26), EDGE)
# 公文红线
rect(64, 72, 192, 77, RED)
# 文字行
y = 94
for w in (74, 80, 92, 62, 84, 48):
    rect(64, y, 64 + w, y + 7, INK)
    y += 18
# 印章
ring(157, 187, 39, 7, SEAL)
ring(157, 187, 26, 3, SEAL)

# 降采样
out = bytearray()
for oy in range(N):
    for ox in range(N):
        r = g = b = a = 0.0
        for dy in range(SS):
            base = (oy * SS + dy) * W + ox * SS
            for dx in range(SS):
                px = buf[base + dx]
                r += px[0] * px[3]
                g += px[1] * px[3]
                b += px[2] * px[3]
                a += px[3]
        if a <= 0:
            out += b"\x00\x00\x00\x00"
        else:
            out += bytes((int(r / a), int(g / a), int(b / a), int(a / (SS * SS))))

raw = bytearray()
row = N * 4
for y in range(N):
    raw.append(0)
    raw += out[y * row:(y + 1) * row]


def chunk(tag: bytes, data: bytes) -> bytes:
    return (struct.pack(">I", len(data)) + tag + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))


png = (b"\x89PNG\r\n\x1a\n"
       + chunk(b"IHDR", struct.pack(">IIBBBBB", N, N, 8, 6, 0, 0, 0))
       + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
       + chunk(b"IEND", b""))

root = Path(__file__).resolve().parent.parent / "static"
(root / "ofd-reader.png").write_bytes(png)

ico = (struct.pack("<HHH", 0, 1, 1)
       + struct.pack("<BBBBHHII", 0, 0, 0, 0, 1, 32, len(png), 22)
       + png)
(root / "ofd-reader.ico").write_bytes(ico)

print(f"png={len(png)}B ico={len(ico)}B -> {root}")
