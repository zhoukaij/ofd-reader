"""OpenAI 兼容 Provider —— 全服务只有这一份请求/解析代码。

参考 AI-D 的 `llm/openai/OpenAICompatibleProvider.ts`：
- 厂商差异用 preset 表达，不按厂商分叉；
- `build_body` 只做「消息 + 工具声明 + 采样参数」组装；
- 响应里同时抽出 `content` 与 `tool_calls`，finish_reason 归一化；
- 错误一律转成 `LlmError`，带 category，便于上层决定「降级」还是「直接报错」。
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

from .transport import HttpTransport, TransportError, UrllibTransport, reason_from_body


class LlmError(Exception):
    """category: config | transport | upstream | protocol"""

    def __init__(self, message: str, category: str = "upstream", details: Any = None) -> None:
        super().__init__(message)
        self.message = message
        self.category = category
        self.details = details


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    arguments: str  # 原始 JSON 字符串，由调用方决定怎么解析

    def parsed(self) -> dict:
        try:
            value = json.loads(self.arguments or "{}")
        except Exception:
            return {}
        return value if isinstance(value, dict) else {}


@dataclass
class LlmResult:
    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    finish_reason: str | None = None
    usage: dict = field(default_factory=dict)
    model: str = ""

    @property
    def want_tools(self) -> bool:
        return bool(self.tool_calls)


def _join_url(base: str, path: str) -> str:
    return base.rstrip("/") + (path if path.startswith("/") else "/" + path)


def _normalize_finish(reason: str | None) -> str | None:
    mapping = {"stop": "stop", "length": "length", "tool_calls": "tool_calls", "content_filter": "content_filter"}
    if reason is None:
        return None
    return mapping.get(reason, "error")


class OpenAICompatibleProvider:
    def __init__(
        self,
        *,
        provider_id: str,
        base_url: str,
        api_key: str,
        default_model: str,
        timeout: float = 90.0,
        temperature: float = 0.35,
        max_tokens: int = 4096,
        chat_path: str = "/chat/completions",
        transport: HttpTransport | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        if not base_url.strip():
            raise LlmError("缺少模型服务地址（baseUrl）", category="config")
        self.id = provider_id
        self.base_url = base_url.rstrip("/")
        self.chat_url = _join_url(self.base_url, chat_path)
        self.api_key = api_key
        self.default_model = default_model
        self.timeout = timeout
        self.temperature = temperature
        self.max_tokens = max_tokens
        self.transport = transport or UrllibTransport()
        self.extra_headers = dict(extra_headers or {})

    # ---- 请求组装 ----
    def build_body(
        self,
        messages: list[dict],
        *,
        tools: list[dict] | None = None,
        tool_choice: str | dict | None = None,
        model: str | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> dict:
        body: dict[str, Any] = {
            "model": (model or self.default_model).strip(),
            "messages": messages,
            "stream": False,
            "temperature": self.temperature if temperature is None else temperature,
            "max_tokens": self.max_tokens if max_tokens is None else max_tokens,
        }
        if tools:
            body["tools"] = tools
            if tool_choice is not None:
                body["tool_choice"] = tool_choice
        return body

    def auth_headers(self) -> dict[str, str]:
        return {"Content-Type": "application/json", "Authorization": f"Bearer {self.api_key}", **self.extra_headers}

    # ---- 调用 ----
    def chat(
        self,
        messages: list[dict],
        *,
        tools: list[dict] | None = None,
        tool_choice: str | dict | None = None,
        model: str | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> LlmResult:
        if not self.api_key:
            raise LlmError("未配置模型密钥（XIYUE_LLM_API_KEY）", category="config")
        body = self.build_body(
            messages,
            tools=tools,
            tool_choice=tool_choice,
            model=model,
            temperature=temperature,
            max_tokens=max_tokens,
        )
        try:
            response = self.transport.post_json(self.chat_url, body, self.auth_headers(), self.timeout)
        except TransportError as exc:
            raise LlmError(f"{exc.message}{exc.hint}", category="transport") from exc

        if response.status < 200 or response.status >= 300:
            raise LlmError(
                f"模型服务 HTTP {response.status}{reason_from_body(response.body)}",
                category="upstream",
                details={"status": response.status, "body": response.body[:500]},
            )
        return self._parse(response.body)

    # ---- 响应解析 ----
    def _parse(self, raw: str) -> LlmResult:
        try:
            data = json.loads(raw)
        except Exception as exc:
            raise LlmError("模型返回体不是合法 JSON", category="protocol", details={"body": raw[:300]}) from exc

        choice = (data.get("choices") or [{}])[0] or {}
        message = choice.get("message") or {}
        content = message.get("content")
        if isinstance(content, list):
            # 少数网关把 content 返回成分片数组
            content = "".join(
                part.get("text", "") if isinstance(part, dict) else str(part) for part in content
            )
        tool_calls: list[ToolCall] = []
        for index, call in enumerate(message.get("tool_calls") or []):
            function = (call or {}).get("function") or {}
            name = (function.get("name") or "").strip()
            if not name:
                continue
            tool_calls.append(
                ToolCall(
                    id=call.get("id") or f"call_{index}",
                    name=name,
                    arguments=function.get("arguments") or "{}",
                )
            )

        usage = data.get("usage") or {}
        return LlmResult(
            content=content if isinstance(content, str) else "",
            tool_calls=tool_calls,
            finish_reason=_normalize_finish(choice.get("finish_reason")),
            usage={
                "promptTokens": usage.get("prompt_tokens", 0),
                "completionTokens": usage.get("completion_tokens", 0),
                "totalTokens": usage.get("total_tokens", 0),
            },
            model=data.get("model") or self.default_model,
        )
