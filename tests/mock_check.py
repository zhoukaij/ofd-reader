"""假模型链路检查：验证「工具调用解析 → 轻校验回执 → 守护层修补」是真在跑。

假模型（app/llm/mock.py）返回的是一份真实格式的 OpenAI 响应，里面故意混进
编造技能 / 不存在 target / 越界参数 / 重复幕四类错，所以这里断言的不是"没报错"，
而是"错被逐条修掉了，且修法可追溯"。
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ["XIYUE_MOCK_LLM"] = "1"

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass

from app.pipeline.director import Director  # noqa: E402
from app.pipeline.document import build_document  # noqa: E402
from tests.smoke import SAMPLE  # noqa: E402

FAIL: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(f"[{'PASS' if ok else 'FAIL'}] {name}{(' :: ' + detail) if detail and not ok else ''}")
    if not ok:
        FAIL.append(name)


def main() -> int:
    doc = build_document(SAMPLE, doc_id="ofd-2026-37")
    result = Director().direct(doc, role="officer", engine="auto")
    data = result.to_public()

    print(f"engine={data['engine']} scenes={len(data['scenes'])} total={data['meta']['totalMs'] / 1000:.1f}s")
    print("meta:", {k: v for k, v in data["meta"].items() if k in ("model", "toolRounds", "toolCalls", "finished")})
    print("rejected:", data["rejected"])
    print("fixes:")
    for fix in data["fixes"]:
        print(f"  - {fix['kind']}: {fix['detail']}")

    check("走的是 llm-tools 路径", data["engine"] == "llm-tools", data["engine"])
    # 9 次 = 1 次 analyze_document + 7 次 add_scene + 1 次 finish
    check("模型的两阶段调用都收到了", data["meta"].get("toolCalls") == 9, str(data["meta"].get("toolCalls")))
    check(
        "编造技能 explode 被拒",
        any(r.get("reason") == "unknown-skill" and r.get("skill") == "explode" for r in data["rejected"]),
        str(data["rejected"]),
    )
    check(
        "不存在的 target 被修正",
        any(f["kind"] == "target-not-in-text" for f in data["fixes"]),
        str(data["fixes"]),
    )
    check(
        "越界强度被夹取",
        any(f["kind"] == "clamp-intensity" for f in data["fixes"]),
        str(data["fixes"]),
    )
    check(
        "越界时长被夹取",
        any(f["kind"] == "clamp-dur" for f in data["fixes"]),
        str(data["fixes"]),
    )
    check(
        "重复幕被合并",
        any(f["kind"] in ("duplicate-scene", "adjacent-duplicate") for f in data["fixes"]),
        str([f["kind"] for f in data["fixes"]]),
    )
    # 回归线：技能是内容判断，守护层不得因「用得太多次」或「与上一幕同技能」把它换掉。
    # 早先这两条配额会把同一类段落的演法强行打散，层级反而看不出来。
    check(
        "模型选的技能没被配额轮换改写",
        not any(f["kind"] in ("skill-quota", "adjacent-duplicate") for f in data["fixes"]),
        str([f["kind"] for f in data["fixes"]]),
    )
    check("幕数补到下限 8 幕", len(data["scenes"]) >= 8, str(len(data["scenes"])))
    check("幕数不超过上限 14 幕", len(data["scenes"]) <= 14, str(len(data["scenes"])))
    check("首幕是 reveal", data["scenes"][0]["skill"] == "reveal", data["scenes"][0]["skill"])
    check("末幕是 stamp", data["scenes"][-1]["skill"] == "stamp", data["scenes"][-1]["skill"])

    bad_targets = [
        (s["p"], s["target"])
        for s in data["scenes"]
        if s["target"] and s["target"].replace(" ", "") not in doc.text_of(s["p"]).replace(" ", "")
    ]
    check("所有 target 都能在原文里找到", not bad_targets, str(bad_targets))

    all_skills = {s["skill"] for s in data["scenes"]}
    check("最终技能全部来自注册表", all_skills <= set(__import__("app.skills.registry", fromlist=["SKILL_IDS"]).SKILL_IDS))

    print("\n最终剧本：")
    for scene in data["scenes"]:
        print(f"  {scene['id']:>3} p={scene['p']:>2} {scene['skill']:<10} i={scene['intensity']:<4} {scene['tag']:<5} target={scene['target'] or '-'}")

    print(f"\n{'=' * 50}\n{'全部通过' if not FAIL else '失败: ' + ', '.join(FAIL)}")
    return 0 if not FAIL else 1


if __name__ == "__main__":
    raise SystemExit(main())
