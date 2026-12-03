"""把 OFD 页面抽成「可视化文本片段 + 行」，供 HTML 预览页渲染与编排。

为什么要算到 TextCode 这一层：
  OFD 里一个 TextObject 的 Boundary 并不等于文字的绘制起点。TextCode 自带
  X/Y（相对 Boundary 左上，单位 pt）和 DeltaX（逐字步进）。不把这些算进去，
  「2020年7月6日」里的数字会跑到汉字底下，渲染出来就是错版。

输出:
  pages[].segs[]  { id, x, baseline, w, fs, text }   x/baseline/w/fs 均为 mm
  pages[].lines[] { text, baseline, segs:[id], mm }
  pages[].images[]

用法:
  python tools/ofd_extract.py "x.ofd" static/doc.json
"""
from __future__ import annotations

import io
import json
import sys
import zipfile
import xml.etree.ElementTree as ET

NS = {"ofd": "http://www.ofdspec.org/2016"}
PT_PER_MM = 0.3528
LINE_TOL_MM = 1.6          # 同一基线的容差（不同字体的 Boundary 顶差可达 1mm）


def _box(s: str) -> tuple[float, float, float, float]:
    p = [float(x) for x in (s or "").replace(",", " ").split()]
    return (p[0], p[1], p[2], p[3]) if len(p) == 4 else (0.0, 0.0, 0.0, 0.0)


def extract(path: str) -> dict:
    z = zipfile.ZipFile(path)
    doc_xml = ET.fromstring(z.read("Doc_0/Document.xml"))
    pb = doc_xml.find(".//ofd:PageArea/ofd:PhysicalBox", NS)
    pw, ph = _box(pb.text)[2:] if pb is not None and pb.text else (210.0, 297.0)

    fonts: dict[str, str] = {}
    for res in ("Doc_0/PublicRes.xml", "Doc_0/DocumentRes.xml"):
        try:
            root = ET.fromstring(z.read(res))
        except KeyError:
            continue
        for f in root.iter("{%s}Font" % NS["ofd"]):
            if f.get("ID") and f.get("FontName"):
                fonts[f.get("ID")] = f.get("FontName")

    pages = []
    for pi, pnode in enumerate(doc_xml.findall(".//ofd:Pages/ofd:Page", NS)):
        proot = ET.fromstring(z.read("Doc_0/" + (pnode.get("BaseLoc") or "")))
        pbox = proot.find(".//ofd:Area/ofd:PhysicalBox", NS)
        w, h = (_box(pbox.text)[2:] if pbox is not None and pbox.text else (pw, ph))

        segs = []
        for to in proot.iter("{%s}TextObject" % NS["ofd"]):
            bx, by, bw, bh = _box(to.get("Boundary"))
            # CTM 可能是非等比：红头「南通市人民政府文件」是 0.2187/0.3528，
            # 横向压扁到 62%。用 PT_PER_MM 一刀切的话红头会直接冲出纸面。
            ctm = [float(v) for v in (to.get("CTM") or "").split()]
            kx = ctm[0] if len(ctm) == 6 and ctm[0] else PT_PER_MM
            ky = ctm[3] if len(ctm) == 6 and ctm[3] else PT_PER_MM
            fs = float(to.get("Size") or 0) * ky
            if fs <= 0:
                continue
            fid = to.get("Font") or ""
            color = ""
            fc = to.find("ofd:FillColor", NS)
            if fc is not None and fc.get("Value"):
                parts = [int(v) for v in fc.get("Value").split()]
                if len(parts) == 3 and parts != [0, 0, 0]:
                    color = "#%02x%02x%02x" % tuple(parts)
            for tc in to.findall("ofd:TextCode", NS):
                text = tc.text or ""
                if not text.strip():
                    continue
                x = bx + float(tc.get("X") or 0) * kx
                baseline = by + float(tc.get("Y") or 0) * ky
                deltas = [float(v) for v in (tc.get("DeltaX") or "").split() if v]
                if len(deltas) >= len(text) - 1 and deltas:
                    width = sum(deltas[: len(text) - 1]) * kx + fs
                    adv = sum(deltas[: len(text) - 1]) / (len(text) - 1) * kx
                else:
                    width = len(text) * fs
                    adv = fs
                segs.append({
                    "id": to.get("ID"), "x": round(x, 3), "baseline": round(baseline, 3),
                    "w": round(width, 3), "fs": round(fs, 3), "adv": round(adv, 3),
                    "fontId": fid, "font": fonts.get(fid, ""), "text": text,
                    "color": color, "sx": round(kx / ky, 4),
                })

        images = []
        for im in proot.iter("{%s}ImageObject" % NS["ofd"]):
            x, y, iw, ih = _box(im.get("Boundary"))
            images.append({"id": im.get("ID"), "x": round(x, 3), "y": round(y, 3),
                           "w": round(iw, 3), "h": round(ih, 3),
                           "res": im.get("ResourceID") or ""})

        pages.append({"index": pi, "w": round(w, 3), "h": round(h, 3),
                      "segs": segs, "images": images})
    font_list = []
    for fid, name in sorted(fonts.items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else 0):
        font_list.append({"id": fid, "name": name,
                          "file": "fonts/font_%s_%s.ttf" % (fid, fid)})
    return {"name": path.replace("\\", "/").rsplit("/", 1)[-1],
            "pageW": round(pw, 3), "pageH": round(ph, 3),
            "fonts": font_list, "pages": pages}


def build_lines(page: dict) -> list[dict]:
    """按基线聚行，行内按 x 排序。

    必须先聚行再按 x 排：整篇是按 (y,x) 全局排序的话，
    同一行里基线差 0.3mm 的数字会被插到汉字中间，
    变成「年7日十五届市政府第月6次」这种乱码。
    """
    rows: list[dict] = []
    for s in sorted(page["segs"], key=lambda s: s["baseline"]):
        hit = None
        for r in rows:
            if abs(r["baseline"] - s["baseline"]) <= LINE_TOL_MM:
                hit = r
                break
        if hit is None:
            rows.append({"baseline": s["baseline"], "segs": [s]})
        else:
            hit["segs"].append(s)
    lines = []
    for r in rows:
        r["segs"].sort(key=lambda s: s["x"])
        lines.append({
            "text": "".join(s["text"] for s in r["segs"]),
            "baseline": round(min(s["baseline"] for s in r["segs"]), 3),
            "mm": round(max(s["fs"] for s in r["segs"]), 3),
            "segs": [s["id"] for s in r["segs"]],
            "x0": round(min(s["x"] for s in r["segs"]), 3),
            "x1": round(max(s["x"] + s["w"] for s in r["segs"]), 3),
        })
    lines.sort(key=lambda ln: (ln["baseline"], ln["x0"]))
    return lines


def main() -> None:
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    doc = extract(sys.argv[1])
    for p in doc["pages"]:
        p["lines"] = build_lines(p)
    with io.open(sys.argv[2], "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)

    print("pages=%d" % len(doc["pages"]))
    for p in doc["pages"]:
        print("  p%d segs=%d lines=%d img=%d" % (p["index"] + 1, len(p["segs"]),
                                                 len(p["lines"]), len(p["images"])))
    for ln in doc["pages"][0]["lines"]:
        print("   [%6.2f] %s" % (ln["baseline"], ln["text"][:70]))


if __name__ == "__main__":
    main()
