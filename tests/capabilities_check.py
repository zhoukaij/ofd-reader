"""能力协商 + textIds 契约验证（离线，不需要起服务）。

python tests/capabilities_check.py
"""
from __future__ import annotations

import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.api import AnalyzeIn, analyze  # noqa: E402
from app.pipeline.document import build_document  # noqa: E402
from app.pipeline.xml import build_xml, CONTRACT_VERSION  # noqa: E402
from app.skills.capabilities import (  # noqa: E402
    CORE_FOUR, Capabilities, core_profile, negotiate, resolve_skill,
)
from app.skills.registry import SKILLS  # noqa: E402
from app.skills.guard import guard_scenes  # noqa: E402
from tests.smoke import SAMPLE  # noqa: E402

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass

FAIL: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" :: {detail}" if detail and not ok else ""))
    if not ok:
        FAIL.append(name)


def main() -> int:
    # ---- 1. 缺省全能力：老客户端行为不变 ----
    full = negotiate()
    check("全能力 22 个技能都可演", len(full.allowed) == len(SKILLS), str(full.allowed))
    check("全能力无降级映射", full.mapping == {}, str(full.mapping))
    check("全能力 profile=full", full.profile == "full")

    # ---- 2. C 端推荐档位 ----
    cpp = negotiate(core_profile())
    # 批阅/印记里只靠 clip/opacity 的四件能演；需要粒子层的公章、泼墨会被裁掉
    expected = {"reveal", "slide", "blink", "glow", "scan", "marker", "countup", "shake",
                "pen", "seal4", "ring", "beam"}
    check("C 端档位可演技能精确匹配", set(cpp.allowed) == expected, str(cpp.allowed))
    for gone in ("chroma", "decode", "stamp", "rotate3d", "wave", "typewriter", "glitch", "spotlight", "gong", "ink"):
        check(f"C 端档位裁掉 {gone}", gone not in cpp.allowed)
    check("stamp 退到 reveal（首末不撞）", cpp.resolve("stamp") == "reveal")
    check("chroma 沿链退到 shake", cpp.resolve("chroma") == "shake")
    check("scan 保留（clipRegion 为真）", cpp.resolve("scan") == "scan")
    check("公章缺粒子层时退到 stamp 再退 reveal", cpp.resolve("gong") == "reveal")

    # ---- 3. 逐级退化 ----
    none = negotiate(Capabilities(
        glyphBoxes=False, textInterp=False, clipRegion=False, layerBlend=False,
        particleLayer=False, pageDim=False, fullRepaint=False,
    ))
    # seal4 不依赖任何可选能力（纯 opacity/scale/rotate），所以它在"全无"档里也能演
    check("七项能力全无时去到 shake 为止", set(none.allowed) == {"reveal", "slide", "blink", "glow", "shake", "seal4"}, str(none.allowed))
    low = negotiate(Capabilities(lowEnd=True))
    check("低配档只留四件套", set(low.allowed) == set(CORE_FOUR), str(low.allowed))
    slow = negotiate(Capabilities(minFrameMs=50))
    check("慢帧先裁高成本", all(s not in slow.allowed for s in ("chroma", "decode", "stamp")), str(slow.allowed))
    check("慢帧 profile=reduced 且压强度", slow.profile == "reduced" and slow.maxIntensity == 1.0)
    check("任意技能的退化终点都是 slide",
          all(resolve_skill(s, Capabilities(lowEnd=True)) in CORE_FOUR for s in
              ("chroma", "decode", "stamp", "glitch", "wave")))

    # ---- 4. 守护层兜底：漏过来的不可用幕也要换掉 ----
    doc = build_document(SAMPLE, doc_id="ofd-2026-37")
    raw = [
        {"p": 0, "skill": "reveal", "tag": "标题", "text": "关于开展安全排查的通知"},
        {"p": 1, "skill": "chroma", "tag": "数据", "text": "截至 2026 年底完成 3.2 万公里整治", "target": "3.2 万公里"},
        {"p": 2, "skill": "stamp", "tag": "落款", "text": "市交通运输局"},
    ]
    guarded = guard_scenes(raw, doc, negotiation=cpp)
    kinds = [f.kind for f in guarded.fixes]
    check("守护层记录能力降级", "capability-degrade" in kinds, str(kinds))
    check("chroma 在守护层换成 shake", guarded.scenes[1]["skill"] == "shake", guarded.scenes[1]["skill"])
    check("stamp 在守护层换成 reveal", guarded.scenes[2]["skill"] == "reveal", guarded.scenes[2]["skill"])
    check("协商后强度被压到 <=1.0", all(s["intensity"] <= 1.0 for s in guarded.scenes), str([s["intensity"] for s in guarded.scenes]))

    # ---- 5. textIds：单对象 / 跨对象 / 忽略空白 ----
    objects = [
        {"id": "tb-1", "text": "关于开展城市地下管网安全隐患专项排查整治的通知", "page": 1, "para": 2},
        {"id": "tb-2", "text": "各区人民政府，", "page": 1, "para": 3},
        {"id": "tb-3", "text": "市各有关部门：", "page": 1, "para": 3},
        {"id": "tb-4", "text": "2026 年 12 月 31 日前", "page": 1, "para": 6},
        {"id": "tb-5", "text": "南通市城市运行管理中心", "page": 1, "para": 14},
    ]
    doc2 = build_document(SAMPLE, doc_id="ofd-x", text_objects=objects)
    check("单对象 target 精确命中", doc2.text_ids_for(14, "南通市城市运行管理中心") == ["tb-5"])
    check("跨对象 target 命中多个", doc2.text_ids_for(3, "各区人民政府，市各有关部门：") == ["tb-2", "tb-3"])
    check("忽略空白仍能定位", doc2.text_ids_for(6, "2026年12月31日前") == ["tb-4"])
    check("找不到的 target 不给 id", doc2.text_ids_for(0, "不存在的文字") == [])

    # ---- 6. XML 契约 1.2 ----
    scenes = [
        {"p": 6, "skill": "blink", "tag": "时限", "target": "2026 年 12 月 31 日前",
         "text": "硬时限", "why": "命中时限", "intensity": 1.0, "dur": 1200, "hold": 500},
    ]
    xml = build_xml(scenes, doc2, negotiation=cpp.to_public())
    root = ET.fromstring(xml)
    check("契约升到 1.2", root.attrib.get("contract") == "1.2", root.attrib.get("contract"))
    check("生成器升到 1.2", "xiyue-agent/1.2" in xml)
    check("根带 profile 与 maxIntensity",
          root.attrib.get("profile") == cpp.profile
          and root.attrib.get("maxIntensity") == f"{cpp.maxIntensity:.2f}", str(root.attrib))
    scene = root.find("scene")
    check("scene 输出 textIds", scene is not None and scene.attrib.get("textIds") == "tb-4",
          scene.attrib if scene is not None else "no scene")
    target_el = scene.find("target") if scene is not None else None
    check("原有 charStart/byteStart 仍在",
          target_el is not None
          and all(k in target_el.attrib for k in ("charStart", "charEnd", "byteStart", "byteEnd")),
          str(target_el.attrib if target_el is not None else "no target"))
    plain_xml = build_xml(scenes, doc, negotiation=full.to_public())
    check("未传 textObjects 时 XML 无 textIds", "textIds=" not in plain_xml)

    # ---- 7. 走一遍真实 API（离线直接调函数，不起服务）----
    result = analyze(AnalyzeIn(
        docId="ofd-2026-37", paragraphs=SAMPLE, role="officer",
        capabilities=core_profile().to_public(),
        textObjects=[{"id": f"t{i+1}", "text": p["t"], "page": 1, "para": i} for i, p in enumerate(SAMPLE)],
    ))
    allowed = set(result["meta"]["negotiation"]["allowed"])
    used = {s["skill"] for s in result["scenes"]}
    check("API 回传协商结果", bool(result["meta"]["negotiation"]))
    check("API 剧本只用可演技能", used <= allowed, str(used - allowed))
    check("API XML 带 textIds", "textIds=" in result["xml"])
    from app.skills.guard import scene_bounds
    from types import SimpleNamespace
    lo, hi = scene_bounds(SimpleNamespace(paragraphs=SAMPLE))
    check(f"API 幕数在 {lo}~{hi}（按文档体量）", lo <= len(result["scenes"]) <= hi, str(len(result["scenes"])))

    try:
        analyze(AnalyzeIn(paragraphs=SAMPLE, capabilities={"glyphBoxes": "yes"}))
        rejected = False
    except HTTPException as exc:
        rejected = exc.status_code == 422 and "glyphBoxes" in str(exc.detail)
    check("非法 capabilities 被 422 拒绝", rejected)

    print(f"\n{len(FAIL)} failed / {len(FAIL) + 38} checks")
    return 1 if FAIL else 0


if __name__ == "__main__":
    raise SystemExit(main())
