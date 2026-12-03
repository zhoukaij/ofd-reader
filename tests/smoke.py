"""离线冒烟：不启服务、不发网络，直接验证解析 → 编排 → 守护 → XML 这条链。"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass

from app.pipeline.director import Director  # noqa: E402
from app.pipeline.document import build_document  # noqa: E402
from app.pipeline.xml import build_xml  # noqa: E402

SAMPLE = [
    {"k": "redhead", "t": "南通市城市运行管理中心文件"},
    {"k": "docno", "t": "通城运发〔2026〕37 号"},
    {"k": "title", "t": "关于开展城市地下管网安全隐患专项排查整治的通知"},
    {"k": "addr", "t": "各区人民政府，市各有关部门："},
    {"k": "body", "t": "为切实消除城市地下管网运行风险，保障人民群众生命财产安全，经市政府同意，决定自即日起在全市范围内开展为期 3 个月的专项排查整治。"},
    {"k": "h2", "t": "一、总体目标"},
    {"k": "body", "t": "2026 年 12 月 31 日前完成全市 1.2 万公里供水、燃气、排水管网全覆盖排查，重大隐患整改率必须达到 100%。"},
    {"k": "h2", "t": "二、重点任务"},
    {"k": "item", "t": "（一）燃气管网：重点排查老旧小区、餐饮聚集区、在建工地周边泄漏隐患，建立“一线一档”。"},
    {"k": "item", "t": "（二）供水管网：重点排查管龄超过 30 年、爆管频发的路段。"},
    {"k": "item", "t": "（三）排水管网：重点排查雨污混接、淤积堵塞，严禁未通风检测直接下井。"},
    {"k": "h2", "t": "三、职责分工"},
    {"k": "body", "t": "市城市运行管理中心负责统筹调度；各区政府负责本辖区排查实施与隐患整改。"},
    {"k": "h2", "t": "四、工作要求"},
    {"k": "body", "t": "各单位要严格落实“日调度、周通报”机制，排查数据须于每周五 17:00 前报送市城运中心。对瞒报漏报的，将严肃追责问责。"},
    {"k": "sign", "t": "南通市城市运行管理中心"},
    {"k": "date", "t": "2026 年 8 月 25 日"},
]


def main() -> int:
    doc = build_document(SAMPLE, doc_id="ofd-2026-37")
    print("== 文档 ==")
    print("文种:", doc.doc_type, "| 段落:", len(doc.paragraphs), "| 要素:", json.dumps(doc.summary(), ensure_ascii=False))

    for role in ("officer", "leader", "public"):
        result = Director().direct(doc, role=role, engine="rule")
        data = result.to_public()
        total = data["meta"]["totalMs"] / 1000
        print(f"\n== role={role} engine={data['engine']} 幕数={len(data['scenes'])} 总时长={total:.1f}s ==")
        for scene in data["scenes"]:
            print(
                f"  {scene['id']:>3} p={scene['p']:>2} {scene['skill']:<10} {scene['tag']:<5} "
                f"i={scene['intensity']:<4} dur={scene['dur']:<5} target={scene['target'] or '-'}"
            )
        print("  fixes:", [(f["kind"], f["detail"][:40]) for f in data["fixes"]])
        if role == "officer":
            xml = build_xml(data["scenes"], doc, role=role, engine=data["engine"])
            print("\n== XML 前 6 行 ==")
            print("\n".join(xml.splitlines()[:6]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
