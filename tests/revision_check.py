"""修订层回归：连续对话 + 定向重试 + 回滚。

用离线假模型与 FakeTransport，验证四件事：
1. 单幕/单段重试只改目标单元，其余幕逐字节不动，守护段与 XML 同步刷新；
2. 第二轮修订确实带着第一轮的历史（连续对话，不是每次从头猜）；
3. 每轮改前留快照，revert 能把产物恢复回去；
4. 越界、无产物、空要求都在入口被拒绝，失败不留下"成功"的轮次。
"""
from __future__ import annotations

import copy
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import config  # noqa: E402
from app.llm.provider import OpenAICompatibleProvider  # noqa: E402
from app.llm.transport import FakeTransport, HttpResponse  # noqa: E402
from app.pipeline import jobs, revisions  # noqa: E402
from tests.pipeline_check import SAMPLE  # noqa: E402

PASS = 0
FAIL = 0


def check(name: str, ok: bool, detail: str = "") -> None:
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"[PASS] {name}")
    else:
        FAIL += 1
        print(f"[FAIL] {name}  {detail}")


def _resp(content: str) -> HttpResponse:
    body = {
        "model": "fake",
        "choices": [{"message": {"content": content}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 12, "completion_tokens": 24, "total_tokens": 36},
    }
    return HttpResponse(status=200, body=json.dumps(body, ensure_ascii=False))


def _build() -> str:
    config.MOCK_LLM = True
    job = jobs.create_job({"paragraphs": SAMPLE, "docId": "r-check", "role": "officer"})
    jid = job["id"]
    for sid in ("classify", "outline", "plan", "perform", "guard"):
        jobs.run_stage(jid, sid)
    return jid


def test_units(jid: str) -> None:
    u = revisions.list_units(jid)
    check("列出全部幕", u["count"] >= 3 and len(u["units"]) == u["count"], str(u["count"]))
    first = u["units"][0]
    check("ref 与 XML 幕号一致", first["ref"] == "s1", first["ref"])
    check("每幕至少一个可点选段", all(x["segments"] for x in u["units"]), "")
    check("段 ref 可回传定位", first["segments"][0]["ref"] == "s1.seg1", str(first["segments"][0]))


def test_scene_retry(jid: str) -> None:
    before = jobs.get_job(jid)["artifacts"]["perform"]["scenes"]
    xml_before = jobs.get_job(jid)["xml"]
    out = revisions.revise(jid, "这一幕改成闪烁，慢一点", scene="s2")
    after = jobs.get_job(jid)["artifacts"]["perform"]["scenes"]

    changed = [i for i in range(len(before)) if before[i] != after[i]]
    check("只改了第 2 幕", changed == [1], str(changed))
    check("手法确实变了", after[1]["skill"] == "blink", str(after[1]))
    check("落点仍是原文片段", after[1]["target"] == before[1]["target"], str(after[1].get("target")))
    check("守护段随修订刷新", jobs.get_job(jid)["stages"]["guard"]["status"] == "done", "")
    check("XML 随修订重出", jobs.get_job(jid)["xml"] != xml_before, "")
    check("记录定位信息", out["turn"]["scope"]["sceneRef"] == "s2", str(out["turn"]["scope"]))
    check("记录字段级差异", any(c["path"].startswith("scenes[1]") for c in out["turn"]["changes"]),
          str(out["turn"]["changes"])[:200])
    check("对话里留下一轮", revisions.get_conversation(jid)["count"] == 1, "")


def test_segment_retry(jid: str) -> None:
    perform = jobs.get_job(jid)["artifacts"]["perform"]
    seg = copy.deepcopy(perform["scenes"][0])
    seg["segments"] = [
        {"kind": "target", "paragraph": seg.get("p"), "target": "第一段", "skill": "glow", "text": "A"},
        {"kind": "target", "paragraph": seg.get("p"), "target": "第二段", "skill": "marker", "text": "B"},
    ]
    perform["scenes"][0] = seg
    jobs.set_artifact(jid, "perform", perform)
    units = revisions.list_units(jid)
    check("多段幕枚举出两段", len(units["units"][0]["segments"]) == 2,
          str(units["units"][0]["segments"]))

    out = revisions.revise(jid, "第二段改为闪烁", scene=0, segment="s1.seg2")
    updated = jobs.get_job(jid)["artifacts"]["perform"]["scenes"][0]
    segs = updated["segments"]
    check("只改第二段", segs[0]["skill"] == "glow" and segs[1]["skill"] == "blink",
          json.dumps(segs, ensure_ascii=False))
    check("段级 scope 落到段号", out["turn"]["scope"]["segmentIndex"] == 1,
          str(out["turn"]["scope"]))


def test_multi_turn_history(jid: str) -> None:
    config.MOCK_LLM = False
    transport = FakeTransport([
        _resp('{"p":0,"skill":"blink","target":"","text":"第一次","why":"先这样"}'),
        _resp('{"p":0,"skill":"glitch","target":"","text":"第二次","why":"再改"}'),
    ])
    provider = OpenAICompatibleProvider(
        provider_id="fake", base_url="http://fake.local/v1", api_key="k",
        default_model="fake-model", transport=transport,
    )
    original = jobs.create_provider
    jobs.create_provider = lambda: (provider, "")
    try:
        out = revisions.revise(jid, "第一轮：换手法", scene=0)
        check("第一轮成功", out["turn"]["status"] == "done", str(out["turn"]))
        out2 = revisions.revise(jid, "第二轮：再换一次", scene=0)
        check("第二轮成功", out2["turn"]["status"] == "done", str(out2["turn"]))
        check("两轮都只调用一次模型", len(transport.calls) == 2, str(len(transport.calls)))
        second = transport.calls[1]["body"]["messages"]
        joined = "\n".join(str(m.get("content") or "") for m in second)
        check("第二轮带上第一轮要求", "第一轮：换手法" in joined, joined[:300])
        check("第二轮带上第一轮结果", "已照做" in joined, joined[:300])
        check("历史不回灌整份产物", "scenes" not in joined.split("【这一幕现状】")[0],
              joined[:300])
        check("对话轮次累加", revisions.get_conversation(jid)["count"] >= 4, "")
    finally:
        jobs.create_provider = original
        config.MOCK_LLM = True


def test_revert(jid: str) -> None:
    before = jobs.get_job(jid)["artifacts"]["perform"]["scenes"]
    out = revisions.revise(jid, "再来一轮用于撤销", scene="s3")
    changed = jobs.get_job(jid)["artifacts"]["perform"]["scenes"]
    check("修订确实生效", changed != before, "")
    rv = revisions.revert(jid, out["turn"]["id"])
    restored = jobs.get_job(jid)["artifacts"]["perform"]["scenes"]
    check("回滚恢复产物", restored == before, "")
    check("回滚追加一条记录", rv["turn"]["mode"] == "revert", str(rv["turn"]))
    try:
        revisions.revert(jid, out["turn"]["id"])
        check("重复回滚被拒绝", False, "竟然通过了")
    except jobs.JobError as exc:
        check("重复回滚被拒绝", exc.status == 409, f"{exc.status} {exc.message}")


def test_errors(jid: str) -> None:
    for bad, code, why in (
        ({"scene": 999}, 422, "越界幕号"),
        ({"scene": "sX"}, 422, "非法 ref"),
        ({"scene": 0, "segment": 99}, 422, "越界段号"),
    ):
        try:
            revisions.revise(jid, "改一下", **bad)
            check(f"拒绝{why}", False, "竟然通过了")
        except jobs.JobError as exc:
            check(f"拒绝{why}", exc.status == code, f"{exc.status} {exc.message}")
    try:
        revisions.revise(jid, "   ")
        check("拒绝空要求", False, "竟然通过了")
    except jobs.JobError as exc:
        check("拒绝空要求", exc.status == 422, str(exc.status))
    # 失败轮次不写进成功历史：只可能留下 status=error 的审计记录
    turns = revisions.get_conversation(jid)["turns"]
    check("失败轮次标为 error", all(t["status"] in ("done", "error") for t in turns), "")


def test_stage_chat_propagate(jid: str) -> None:
    config.MOCK_LLM = True
    before = jobs.get_job(jid)["artifacts"]["classify"]
    out = revisions.revise(jid, "把文种重新判一下", stage_id="classify", propagate=True)
    after = jobs.get_job(jid)
    check("阶段级修订改了目标产物", after["artifacts"]["classify"] != before, "")
    check("propagate 重跑下游", after["stages"]["guard"]["status"] == "done",
          json.dumps({k: v.get("status") for k, v in after["stages"].items()}, ensure_ascii=False))
    check("阶段级 mode 正确", out["turn"]["mode"] == "stage", str(out["turn"]["mode"]))


def test_paragraph_retry(jid: str) -> None:
    """按段落重编：只重排这一段，其它段的幕逐字节不动，段序不能乱。"""
    config.MOCK_LLM = True
    perform = jobs.get_job(jid)["artifacts"]["perform"]
    scenes = copy.deepcopy(perform["scenes"])
    # 造一个「这一段原来没有幕」的场景：最常见的情形（长文里某段被漏掉）
    doc = jobs.rebuild_doc(jobs._load_job(jid))
    used = {s.get("p") for s in scenes}
    p_missing = next((i for i in range(len(doc.paragraphs)) if i not in used), 0)
    jobs.set_artifact(jid, "perform", {"scenes": scenes})
    out = revisions.revise_paragraph(jid, p_missing, "这一段补两幕，把时限和责任人点出来")
    after = jobs.get_job(jid)["artifacts"]["perform"]["scenes"]

    added = [s for s in after if s.get("p") == p_missing]
    others_before = [s for s in scenes if s.get("p") != p_missing]
    others_after = [s for s in after if s.get("p") != p_missing]
    check("段落重编确实新增了幕", len(added) >= 1, str(len(added)))
    check("其它段一字未动", others_before == others_after, "")
    check("按段落号插回、没有甩到末尾", [s["p"] for s in after] == sorted(s["p"] for s in after),
          str([s["p"] for s in after]))
    check("段落重编的 mode 正确", out["turn"]["mode"] == "paragraph", str(out["turn"]["mode"]))
    check("段落重编刷新了守护段", jobs.get_job(jid)["stages"]["guard"]["status"] == "done", "")


if __name__ == "__main__":
    jid = _build()
    test_units(jid)
    test_scene_retry(jid)
    test_segment_retry(jid)
    test_multi_turn_history(jid)
    test_revert(jid)
    test_errors(jid)
    test_stage_chat_propagate(jid)
    test_paragraph_retry(jid)
    print(f"\n{PASS} passed, {FAIL} failed")
    sys.exit(1 if FAIL else 0)
