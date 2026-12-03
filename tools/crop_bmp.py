"""Crop a region from a BMP using only the standard library (no PIL)."""
from __future__ import annotations

import struct
import sys


def crop(src: str, dst: str, x0: int, y0: int, x1: int, y1: int, scale: int = 3) -> None:
    data = open(src, "rb").read()
    off = struct.unpack_from("<I", data, 10)[0]
    w, h = struct.unpack_from("<ii", data, 18)
    bpp = struct.unpack_from("<H", data, 28)[0]
    assert bpp in (24, 32), f"unsupported bpp {bpp}"
    bytes_pp = bpp // 8
    stride = ((w * bytes_pp + 3) // 4) * 4

    cw, ch = x1 - x0, y1 - y0
    # BMP rows are bottom-up
    rows = []
    for yy in range(y0, y1):
        row_bmp = h - 1 - yy  # top-down y -> bmp row index
        start = off + row_bmp * stride + x0 * bytes_pp
        rows.append(data[start:start + cw * bytes_pp])

    ow, oh = cw * scale, ch * scale
    ostride = ((ow * 3 + 3) // 4) * 4
    odata = bytearray()
    for row in reversed(rows):  # back to bottom-up
        line = bytearray()
        for xx in range(cw):
            px = row[xx * bytes_pp:xx * bytes_pp + 3]  # BGR
            for _ in range(scale):
                line += px
        line += b"\x00" * (ostride - len(line))
        for _ in range(scale):
            odata += line

    header = bytearray()
    header += b"BM"
    header += struct.pack("<I", 54 + len(odata))
    header += struct.pack("<HH", 0, 0)
    header += struct.pack("<I", 54)
    header += struct.pack("<IiiHHIIiiII", 40, ow, oh, 1, 24, 0, len(odata), 0, 0, 0, 0)
    open(dst, "wb").write(bytes(header) + bytes(odata))
    print("OK", ow, oh)


if __name__ == "__main__":
    crop(sys.argv[1], sys.argv[2],
         int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6]),
         int(sys.argv[7]) if len(sys.argv) > 7 else 3)
