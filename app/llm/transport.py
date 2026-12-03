"""HTTP 传输层。

依赖倒置：Provider 只依赖 `HttpTransport` 接口，因此单测可以注入 FakeTransport
完全不发网络请求 —— 这一点是从 AI-D 的 `base/httpClient.ts` 直接学来的，
它让「解析 + 校验」这段最容易出错的逻辑变得可回归。

两个必须踩过的坑，这里都写死：
1. **必须直连**：走系统代理时，本机服务没起会被代理伪装成 `502 Bad Gateway`，
   前端看到「网关挂了」，真相是「目标端口没人监听」。所以用空的 ProxyHandler。
2. **错误体要抠人话**：上游回的是 `{"error":{"message":...}}` 或 `{"detail":...}`，
   只报「HTTP 401」等于没报，用户不知道是 Key 错还是模型名错。
"""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class HttpResponse:
    status: int
    body: str


class TransportError(Exception):
    """网络层失败（连不上 / DNS / 超时），与「上游返回了错误码」区分开。"""

    def __init__(self, message: str, hint: str = "") -> None:
        super().__init__(message)
        self.message = message
        self.hint = hint


class HttpTransport(Protocol):
    def post_json(
        self,
        url: str,
        body: dict,
        headers: dict[str, str],
        timeout: float,
    ) -> HttpResponse:  # pragma: no cover - 协议声明
        ...


def reason_from_body(payload: str) -> str:
    """从错误响应体里抠出可读原因，供最终错误文案使用。"""
    text = (payload or "").strip()
    if not text:
        return ""
    try:
        parsed = json.loads(text)
    except Exception:
        return f"：{text[:200]}"
    if isinstance(parsed, dict):
        err = parsed.get("error")
        if isinstance(err, str) and err:
            return f"：{err}"
        if isinstance(err, dict):
            msg = err.get("message") or err.get("msg")
            if isinstance(msg, str) and msg:
                return f"：{msg}"
        detail = parsed.get("detail")
        if isinstance(detail, str) and detail:
            return f"：{detail}"
    return f"：{text[:200]}"


class UrllibTransport(HttpTransport):
    """标准库实现：AI 运行环境常常没有 requests/httpx，urllib 一定在。"""

    def post_json(self, url: str, body: dict, headers: dict[str, str], timeout: float) -> HttpResponse:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(url, data=data, headers=headers, method="POST")
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(request, timeout=timeout) as response:
                raw = response.read().decode("utf-8", "replace")
                return HttpResponse(status=response.status, body=raw)
        except urllib.error.HTTPError as exc:
            # 上游真的回了 4xx/5xx：把响应体带出去，别吞掉，调用方要据此说清是谁的问题
            try:
                payload = exc.read().decode("utf-8", "replace")
            except Exception:
                payload = ""
            return HttpResponse(status=exc.code, body=payload or str(exc.reason))
        except Exception as exc:  # 连不上目标本身
            hint = ""
            lowered = str(exc).lower()
            if isinstance(exc, urllib.error.URLError) or "refused" in lowered or "10061" in lowered:
                hint = f"（目标 {url} 没有服务在监听，或本机网络不放行）"
            elif "timed out" in lowered or "timeout" in lowered:
                hint = "（连接超时，检查网络 / 代理 / 上游地址）"
            raise TransportError(f"无法连接模型服务：{exc}", hint) from exc


class FakeTransport(HttpTransport):
    """测试替身：按队列返回预设响应，记录收到的请求体。"""

    def __init__(self, responses: list[HttpResponse] | None = None) -> None:
        self.responses = list(responses or [])
        self.calls: list[dict] = []

    def post_json(self, url: str, body: dict, headers: dict[str, str], timeout: float) -> HttpResponse:
        self.calls.append({"url": url, "body": body, "headers": dict(headers)})
        if not self.responses:
            return HttpResponse(status=500, body='{"error":{"message":"FakeTransport 没有预置响应"}}')
        return self.responses.pop(0)
