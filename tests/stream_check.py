"""事件流检查：编排过程是真事件，不是定时器编出来的假动作。

`/api/analyze/stream` 把 Director 内部每一步（第几轮请求、调了什么工具、
回执给了什么账目、守护改了几处）实时推给前端。这里用假模型跑一遍，
断言事件序列本身：必须覆盖阶段/请求/工具/回执/守护五类，顺序符合真实执行顺序，
并且「前端断开」不能把编排带崩。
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

    events: list[dict] = []
    result = Director().direct(doc, role="officer", engine="auto", on_event=events.append)
    kinds = [e["t"] for e in events]

    print(f"事件 {len(events)} 条：{kinds}")
    for e in events[:6]:
        print(f"  {e['t']:<8} {e['msg']}")
    print("  ...")
    for e in events[-3:]:
        print(f"  {e['t']:<8} {e['msg']}")

    check("编排仍然成功返回剧本", len(result.scenes) > 0, str(len(result.scenes)))
    check("每条事件都有类型和文案", all(e.get("t") and e.get("msg") for e in events))

    for want in ("phase", "round", "tool", "budget", "guard"):
        check(f"有 {want} 事件", want in kinds, str(kinds))

    # 顺序：能力协商在请求之前，守护在最后一次工具调用之后
    first_phase = kinds.index("phase") if "phase" in kinds else -1
    first_round = kinds.index("round") if "round" in kinds else -1
    last_guard = len(kinds) - 1 - kinds[::-1].index("guard") if "guard" in kinds else -1
    last_tool = len(kinds) - 1 - kinds[::-1].index("tool") if "tool" in kinds else -1
    check("能力协商早于第 1 轮请求", 0 <= first_phase < first_round, f"phase@{first_phase} round@{first_round}")
    check("守护校验在工具调用之后", last_guard > last_tool, f"guard@{last_guard} tool@{last_tool}")

    # 事件文案必须带真实数字，不能是空的「处理中」
    tool_msgs = [e["msg"] for e in events if e["t"] == "tool"]
    check("工具事件说明了调了什么", any("analyze_document" in m for m in tool_msgs), str(tool_msgs[:2]))
    check("工具事件带上了幕数", any("幕" in m for m in tool_msgs), str(tool_msgs[:2]))
    guard_msg = next((e["msg"] for e in events if e["t"] == "guard"), "")
    check("守护事件报了通过幕数与修改数", "通过" in guard_msg and "改" in guard_msg, guard_msg)

    # 前端断开（sink 抛错）不能影响编排
    def boom(_ev: dict) -> None:
        raise RuntimeError("连接已断开")

    try:
        result2 = Director().direct(doc, role="officer", engine="auto", on_event=boom)
        ok2 = len(result2.scenes) > 0
        detail2 = ""
    except Exception as exc:  # noqa: BLE001
        ok2 = False
        detail2 = f"{type(exc).__name__}: {exc}"
    check("事件出口抛错不影响编排结果", ok2, detail2)

    # 不传 sink 时与旧调用方式完全兼容
    result3 = Director().direct(doc, role="officer", engine="auto")
    check("不传事件出口时行为不变", len(result3.scenes) == len(result.scenes),
          f"{len(result3.scenes)} vs {len(result.scenes)}")

    print(f"\n{'=' * 50}\n{'全部通过' if not FAIL else '失败: ' + ', '.join(FAIL)}")
    return 0 if not FAIL else 1


if __name__ == "__main__":
    raise SystemExit(main())
