"""Provider 层自检：不发真实网络，用 FakeTransport 验证请求组装与错误转译。

这三件事最容易在线上出问题，而且出问题时症状都很含糊：
- 上游 4xx 被吞成「HTTP 401」，用户不知道是 Key 错还是模型名错；
- 连不上被代理伪装成 502，看着像「网关挂了」，其实是本机端口没人听；
- 模型返回非 JSON（网关 HTML 错误页）时报 `Unexpected token <`。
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

from app.llm.provider import LlmError, OpenAICompatibleProvider  # noqa: E402
from app.llm.transport import FakeTransport, HttpResponse, TransportError  # noqa: E402

FAIL: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" :: {detail}" if detail and not ok else ""))
    if not ok:
        FAIL.append(name)


def provider_with(*responses: HttpResponse) -> tuple[OpenAICompatibleProvider, FakeTransport]:
    transport = FakeTransport(list(responses))
    provider = OpenAICompatibleProvider(
        provider_id="deepseek",
        base_url="https://api.deepseek.com/v1/",
        api_key="sk-test",
        default_model="deepseek-chat",
        transport=transport,
    )
    return provider, transport


def main() -> int:
    # ---- 1. 正常响应：content + tool_calls 都要抽出来 ----
    payload = """{"model":"deepseek-chat","choices":[{"message":{"role":"assistant","content":"",
      "tool_calls":[{"id":"call_1","type":"function","function":{"name":"add_scene","arguments":"{\\"paragraph\\":2,\\"skill\\":\\"reveal\\"}"}}]},
      "finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}"""
    provider, transport = provider_with(HttpResponse(200, payload))
    result = provider.chat([{"role": "user", "content": "hi"}])
    check("解析出 1 个工具调用", len(result.tool_calls) == 1, str(result.tool_calls))
    check("工具名正确", result.tool_calls[0].name == "add_scene", result.tool_calls[0].name)
    check("工具参数能解析回 dict", result.tool_calls[0].parsed().get("skill") == "reveal", str(result.tool_calls[0].parsed()))
    check("finish_reason 归一化", result.finish_reason == "tool_calls", str(result.finish_reason))
    check("usage 被记录", result.usage.get("totalTokens") == 15, str(result.usage))

    call = transport.calls[0]
    check("请求打到 /chat/completions", call["url"] == "https://api.deepseek.com/v1/chat/completions", call["url"])
    check("带上 Bearer 头", call["headers"].get("Authorization") == "Bearer sk-test", str(call["headers"]))
    check("请求体带 model", call["body"].get("model") == "deepseek-chat", str(call["body"].get("model")))
    check("非流式请求 stream=false", call["body"].get("stream") is False)

    # ---- 2. tools 只在传了的时候才进请求体 ----
    provider, transport = provider_with(HttpResponse(200, payload))
    provider.chat([{"role": "user", "content": "hi"}], tools=[{"type": "function", "function": {"name": "x"}}], tool_choice="auto")
    check("传 tools 时请求体带 tools", "tools" in transport.calls[0]["body"])
    check("传 tool_choice 时一并带上", transport.calls[0]["body"].get("tool_choice") == "auto")

    provider, transport = provider_with(HttpResponse(200, payload))
    provider.chat([{"role": "user", "content": "hi"}])
    check("没传 tools 时请求体不带 tools", "tools" not in transport.calls[0]["body"])

    # ---- 3. 上游 401：错误文案要点名原因 ----
    provider, _ = provider_with(HttpResponse(401, '{"error":{"message":"Incorrect API key provided"}}'))
    try:
        provider.chat([{"role": "user", "content": "hi"}])
        check("401 抛 LlmError", False, "没有抛异常")
    except LlmError as exc:
        check("401 抛 LlmError", True)
        check("错误文案含状态码", "401" in exc.message, exc.message)
        check("错误文案含上游原因", "Incorrect API key" in exc.message, exc.message)
        check("category 为 upstream", exc.category == "upstream", exc.category)

    # ---- 4. 网关回 HTML：归类为 protocol，不给用户看 HTML ----
    provider, _ = provider_with(HttpResponse(200, "<html><body>502 Bad Gateway</body></html>"))
    try:
        provider.chat([{"role": "user", "content": "hi"}])
        check("非 JSON 抛 LlmError", False, "没有抛异常")
    except LlmError as exc:
        check("非 JSON 抛 LlmError", True)
        check("category 为 protocol", exc.category == "protocol", exc.category)
        check("错误文案是中文人话", "不是合法 JSON" in exc.message, exc.message)

    # ---- 5. 连不上：category=transport，而不是伪装成上游错误 ----
    class DeadTransport(FakeTransport):
        def post_json(self, url, body, headers, timeout):
            raise TransportError(f"无法连接模型服务：Connection refused", "（目标没有服务在监听）")

    provider = OpenAICompatibleProvider(
        provider_id="custom", base_url="http://127.0.0.1:9/v1", api_key="k", default_model="m",
        transport=DeadTransport([]),
    )
    try:
        provider.chat([{"role": "user", "content": "hi"}])
        check("连不上抛 LlmError", False, "没有抛异常")
    except LlmError as exc:
        check("连不上抛 LlmError", True)
        check("category 为 transport", exc.category == "transport", exc.category)
        check("带出可操作提示", "没有服务在监听" in exc.message, exc.message)

    # ---- 6. 没密钥直接拒绝，不发网络 ----
    provider = OpenAICompatibleProvider(
        provider_id="custom", base_url="http://x/v1", api_key="", default_model="m", transport=FakeTransport([]),
    )
    try:
        provider.chat([{"role": "user", "content": "hi"}])
        check("无密钥抛 config 错误", False, "没有抛异常")
    except LlmError as exc:
        check("无密钥抛 config 错误", exc.category == "config", exc.category)
        check("文案指向具体环境变量", "XIYUE_LLM_API_KEY" in exc.message, exc.message)

    print(f"\n{'=' * 52}")
    print("全部通过" if not FAIL else f"失败 {len(FAIL)} 项: {', '.join(FAIL)}")
    return 0 if not FAIL else 1


if __name__ == "__main__":
    raise SystemExit(main())
