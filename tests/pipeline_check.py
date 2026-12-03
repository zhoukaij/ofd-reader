"""编排流水线回归：验证「每一步独立执行、独立落盘、可改可续跑」是真的。

覆盖四件事：
1. 六段能从零跑到 XML（用离线假模型，不联网）；
2. 模型返回不合法 JSON 时会自纠一次，而不是直接失败；
3. 人工改某一段产物后，下游能接着跑；
4. 前序没跑就跳着跑会被拒绝（依赖在接口层成立，不靠提示词自觉）。
"""
from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import config  # noqa: E402
from app.llm.provider import OpenAICompatibleProvider  # noqa: E402
from app.llm.transport import FakeTransport, HttpResponse  # noqa: E402
from app.pipeline import jobs, spec  # noqa: E402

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


SAMPLE = [
    {"k": "title", "t": "重庆市城市管理局关于开展燃气安全隐患排查整治的通知"},
    {"k": "addr", "t": "各区县人民政府，市政府各部门："},
    {"k": "body", "t": "为切实防范燃气安全事故，经市政府同意，决定自即日起至2026年12月31日开展全市燃气安全隐患排查整治。"},
    {"k": "h2", "t": "一、排查范围"},
    {"k": "body", "t": "覆盖全市管道燃气经营企业、瓶装液化气供应站，以及餐饮场所、老旧小区等重点用气部位。"},
    {"k": "h2", "t": "二、时限要求"},
    {"k": "body", "t": "各单位须于2026年12月31日前完成全部排查，每周五17:00前报送本周进度。"},
    {"k": "body", "t": "排查发现重大隐患的一律暂停营业，严禁瞒报、漏报、迟报。"},
    {"k": "sign", "t": "重庆市城市管理局"},
    {"k": "date", "t": "2026年11月28日"},
]


def _resp(content: str) -> HttpResponse:
    body = {
        "model": "fake",
        "choices": [{"message": {"content": content}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
    }
    return HttpResponse(status=200, body=json.dumps(body, ensure_ascii=False))


def test_chain_with_mock() -> str:
    config.MOCK_LLM = True
    job = jobs.create_job({"paragraphs": SAMPLE, "docId": "t-chain", "role": "officer"})
    jid = job["id"]
    for sid in ("classify", "outline", "plan", "perform", "guard"):
        jobs.run_stage(jid, sid)
    detail = jobs.get_job(jid)

    stages = detail["definition"]["stages"]
    check("流程默认六步", [s["id"] for s in stages] == ["ingest", "classify", "outline", "plan", "perform", "guard"],
          str([s["id"] for s in stages]))
    check("六段产物齐全", all(detail["artifacts"].get(s["id"]) is not None for s in stages),
          str(sorted(detail["artifacts"])))
    scenes = detail["artifacts"]["guard"]["scenes"]
    check("守护段产出幕", len(scenes) >= 3, str(len(scenes)))
    check("每幕都有技能", all(s.get("skill") for s in scenes), json.dumps(scenes[:1], ensure_ascii=False))
    check("XML 带契约版本", 'contract="1.2"' in detail["xml"], detail["xml"][:120])
    check("XML 幕数与守护段一致", detail["xml"].count("<scene ") == len(scenes),
          f'{detail["xml"].count("<scene ")}/{len(scenes)}')
    check("状态全部 done", all(detail["stages"][s["id"]]["status"] == "done" for s in stages),
          json.dumps({k: v.get("status") for k, v in detail["stages"].items()}, ensure_ascii=False))
    return jid


def test_dependency_guard() -> None:
    config.MOCK_LLM = True
    job = jobs.create_job({"paragraphs": SAMPLE, "docId": "t-dep"})
    jid = job["id"]
    try:
        jobs.run_stage(jid, "plan")
        check("跳步被拒绝", False, "plan 在前序未跑时竟然成功了")
    except jobs.JobError as exc:
        check("跳步被拒绝", exc.status == 409, f"{exc.status} {exc.message}")
    check("被拒后状态不脏", jobs.get_job(jid)["stages"].get("plan", {}).get("status") is None,
          json.dumps(jobs.get_job(jid)["stages"], ensure_ascii=False))


def test_self_correct() -> None:
    config.MOCK_LLM = False
    transport = FakeTransport([
        _resp("好的，这是结果：不是 JSON"),
        _resp('{"docType":"通知","confidence":0.9,"theme":"燃气隐患排查整治","purpose":"整改隐患"}'),
    ])
    provider = OpenAICompatibleProvider(
        provider_id="fake", base_url="http://fake.local/v1", api_key="k",
        default_model="fake-model", transport=transport,
    )
    original = jobs.create_provider
    jobs.create_provider = lambda: (provider, "")
    try:
        job = jobs.create_job({"paragraphs": SAMPLE, "docId": "t-retry"})
        jid = job["id"]
        out = jobs.run_stage(jid, "classify")
        meta = out["job"]["stages"]["classify"]
        check("非法返回触发自纠", meta.get("attempts") == 2, str(meta))
        check("自纠后产出正确", out["artifact"].get("docType") == "通知",
              json.dumps(out["artifact"], ensure_ascii=False))
        check("记录模型用量", meta.get("usage", {}).get("totalTokens") == 60,
              json.dumps(meta.get("usage"), ensure_ascii=False))
        check("收到两次请求", len(transport.calls) == 2, str(len(transport.calls)))
        second = transport.calls[1]["body"]["messages"]
        check("自纠时把错误告诉模型", any("不是合法 JSON" in (m.get("content") or "") for m in second),
              json.dumps([m.get("role") for m in second], ensure_ascii=False))
    finally:
        jobs.create_provider = original


def test_edit_and_continue(jid: str) -> None:
    config.MOCK_LLM = True
    detail = jobs.get_job(jid)
    outline = detail["artifacts"]["outline"]
    before = len(outline.get("sections") or [])
    outline["sections"] = (outline.get("sections") or [])[:1]
    outline["sections"][0]["heading"] = "人工改过的第一节"
    jobs.set_artifact(jid, "outline", outline)

    edited = jobs.get_job(jid)
    check("产物可回写", edited["artifacts"]["outline"]["sections"][0]["heading"] == "人工改过的第一节",
          json.dumps(edited["artifacts"]["outline"], ensure_ascii=False)[:120])
    check("回写后标记为 edited", edited["stages"]["outline"]["status"] == "edited",
          str(edited["stages"]["outline"]))

    jobs.run_stage(jid, "plan", force=True)
    after = jobs.get_job(jid)
    check("下游可基于改过的产物重跑", after["stages"]["plan"]["status"] == "done",
          str(after["stages"]["plan"]))
    check("改后节数确实变少", before >= len(outline["sections"]), f"{before} -> {len(outline['sections'])}")


def test_definition_guard() -> None:
    for bad, why in (
        ({"stages": []}, "空流程"),
        ({"stages": [{"id": "Bad Id", "kind": "llm", "prompt": "x"}]}, "非法 id"),
        ({"stages": [{"id": "a", "kind": "llm", "prompt": ""}]}, "空提示词"),
        ({"stages": [{"id": "a", "kind": "llm", "prompt": "x"}, {"id": "a", "kind": "code"}]}, "id 重复"),
    ):
        try:
            spec.normalize(bad)
            check(f"拒绝{why}", False, "竟然通过了")
        except spec.PipelineError:
            check(f"拒绝{why}", True)
    check("默认流程本身合法", bool(spec.normalize(spec.DEFAULT_PIPELINE)["stages"]))


if __name__ == "__main__":
    jid = test_chain_with_mock()
    test_dependency_guard()
    test_self_correct()
    test_edit_and_continue(jid)
    test_definition_guard()
    print(f"\n{PASS} passed, {FAIL} failed")
    sys.exit(1 if FAIL else 0)
