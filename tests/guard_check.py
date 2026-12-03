"""守护层行为检查：把「模型会说错、但不该被错判」的几件事逐条钉住。

这里断言的是守护层自己的判断力，不是模型：
1. 落点逐字在原文、只有段号写错时，要把幕挪过去，不能把正确的落点清空
   （六段流水线实测 12/12 栽在这条上，旧逻辑把整片演出洗成"没有落点"）；
2. 真的不存在的落点仍然要拦，宽容只给"可验证的笔误"，不给"编造"；
3. 末幕已经盖过印（含能力受限时的 seal4 退化位）时，不许再补第二枚；
4. 需要补收尾时，客户端画不出粒子层就用 seal4，不要拿"标题揭示"去收尾。
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass

from app.pipeline.document import build_document  # noqa: E402
from app.skills.capabilities import Capabilities, negotiate  # noqa: E402
from app.skills.guard import enforce_open_close, guard_scenes  # noqa: E402
from tests.smoke import SAMPLE  # noqa: E402

FAIL: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(f"[{'PASS' if ok else 'FAIL'}] {name}{(' :: ' + detail) if detail and not ok else ''}")
    if not ok:
        FAIL.append(name)


def scenes_of(guarded) -> list[dict]:
    return guarded.scenes


def main() -> int:
    doc = build_document(SAMPLE, doc_id="guard-check")
    print(f"文档 {len(doc.paragraphs)} 段 · 文种 {doc.doc_type}\n")

    # ---------- A. 段号整体错位（模型把 p 写成幕的序号）----------
    raw = [
        {"p": 0, "skill": "reveal", "tag": "立题",
         "target": "关于开展城市地下管网安全隐患专项排查整治的通知"},
        {"p": 1, "skill": "countup", "tag": "指标",
         "target": "重大隐患整改率必须达到100%"},
        {"p": 2, "skill": "marker", "tag": "红线",
         "target": "严禁未通风检测直接下井"},
        {"p": 3, "skill": "stamp", "tag": "签发",
         "target": "南通市城市运行管理中心"},
    ]
    g = guard_scenes(raw, doc, source="pipeline")
    kinds = [f.kind for f in g.fixes]
    print("A 段号错位 →", [(s["p"], s["skill"], s["target"]) for s in scenes_of(g)])
    check("A 错位幕全部被挪到落点真正所在段", [s["p"] for s in scenes_of(g)] == [2, 6, 10, 15],
          str([s["p"] for s in scenes_of(g)]))
    check("A 记为 paragraph-realign 而不是清空落点", kinds.count("paragraph-realign") == 4, str(kinds))
    check("A 没有丢掉任何一个落点", not any(f.kind == "target-not-in-text" for f in g.fixes), str(kinds))
    check("A 公章不落在红头段（同名出现在版头与落款两处）", scenes_of(g)[3]["p"] == 15,
          str(scenes_of(g)[3]["p"]))

    # ---------- B. 真的不存在的落点仍然要拦 ----------
    bad = guard_scenes([{"p": 4, "skill": "marker", "tag": "套话",
                         "target": "加强组织领导强化责任落实"}], doc, source="pipeline")
    bad_kinds = [f.kind for f in bad.fixes]
    print("B 幻觉落点 →", bad_kinds)
    check("B 编造的落点仍被拦下", "target-not-in-text" in bad_kinds, str(bad_kinds))
    check("B 编造的落点不会被「挪段」救活", "paragraph-realign" not in bad_kinds, str(bad_kinds))

    # ---------- C. 末幕已盖 seal4，不许再补一枚 ----------
    weak = negotiate(Capabilities.from_payload({"particleLayer": False}))
    no_stamp = [
        {"p": 2, "skill": "reveal", "tag": "立题",
         "target": "关于开展城市地下管网安全隐患专项排查整治的通知"},
        {"p": 6, "skill": "countup", "tag": "指标", "target": "1.2 万公里"},
        {"p": 15, "skill": "seal4", "tag": "签发", "target": "南通市城市运行管理中心"},
    ]
    c_fixes: list = []
    out = enforce_open_close([dict(s) for s in no_stamp], doc, c_fixes, weak)
    c_kinds = [f.kind for f in c_fixes]
    print("C 末幕 seal4 →", [(s["p"], s["skill"]) for s in out], c_kinds)
    check("C seal4 已收尾时不再改写末幕", "last-scene-stamp" not in c_kinds, str(c_kinds))
    check("C 也不会再补第二枚印（机关名与日期同属落款）", "append-sign" not in c_kinds, str(c_kinds))
    check("C 只有一枚印且仍在落款处",
          [s["skill"] for s in out].count("seal4") == 1 and out[-1]["p"] in (15, 16),
          str([(s["p"], s["skill"]) for s in out]))

    # ---------- D. 缺末幕时，能力受限退到 seal4 ----------
    no_close = [
        {"p": 2, "skill": "reveal", "tag": "立题",
         "target": "关于开展城市地下管网安全隐患专项排查整治的通知"},
        {"p": 6, "skill": "countup", "tag": "指标", "target": "1.2 万公里"},
    ]
    d_fixes: list = []
    out_d = enforce_open_close([dict(s) for s in no_close], doc, d_fixes, weak)
    d_kinds = [f.kind for f in d_fixes]
    print("D 缺末幕 →", [(s["p"], s["skill"]) for s in out_d], d_kinds)
    check("D 补上了收尾幕", "append-sign" in d_kinds, str(d_kinds))
    check("D 收尾用的是 seal4 而不是 reveal", out_d[-1]["skill"] == "seal4", out_d[-1]["skill"])
    check("D 收尾落在落款处（机关名或成文日期）", out_d[-1]["p"] in (15, 16), str(out_d[-1]["p"]))

    # ---------- E. 首幕：红头被摘、标题提到开局 ----------
    # 摘红头只在幕数够多时做（len > 6），否则短文档会被摘到没得演，所以这里给 7 幕。
    opening = [
        {"p": 0, "skill": "slide", "tag": "发文机关", "target": None},
        {"p": 2, "skill": "typewriter", "tag": "标题",
         "target": "关于开展城市地下管网安全隐患专项排查整治的通知"},
        {"p": 4, "skill": "glow", "tag": "依据", "target": "经市政府同意"},
        {"p": 6, "skill": "countup", "tag": "指标", "target": "1.2 万公里"},
        {"p": 10, "skill": "marker", "tag": "红线", "target": "严禁未通风检测直接下井"},
        {"p": 13, "skill": "blink", "tag": "追责", "target": "严肃追责问责"},
        {"p": 15, "skill": "stamp", "tag": "签发", "target": "南通市城市运行管理中心"},
    ]
    e_fixes: list = []
    out_e = enforce_open_close([dict(s) for s in opening], doc, e_fixes, None)
    e_kinds = [f.kind for f in e_fixes]
    print("E 开场 →", [(s["p"], s["skill"]) for s in out_e], e_kinds)
    check("E 红头幕被摘掉", any(k == "drop-masthead" for k in e_kinds), str(e_kinds))
    check("E 首幕是标题揭示", (out_e[0]["p"], out_e[0]["skill"]) == (2, "reveal"),
          str((out_e[0]["p"], out_e[0]["skill"])))
    check("E 首幕不再演红头", out_e[0]["p"] != 0, str(out_e[0]["p"]))

    print(f"\n{'=' * 50}\n{'' if FAIL else '全部通过'}{('失败: ' + ', '.join(FAIL)) if FAIL else ''}")
    return 0 if not FAIL else 1


if __name__ == "__main__":
    raise SystemExit(main())
