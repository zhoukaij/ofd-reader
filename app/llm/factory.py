"""Provider 工厂：把「配置」翻译成「可调用的对象」。

配置的优先级刻意和 AI-D 保持一致：**显式填的 baseUrl / model 覆盖 preset 默认值**。
这样同一份代码既能连 DeepSeek，也能连内网自建网关，不用改代码、不用发版。
"""
from __future__ import annotations

from .. import config
from .presets import find_preset
from .provider import OpenAICompatibleProvider
from .transport import HttpTransport


def create_provider(transport: HttpTransport | None = None) -> tuple[OpenAICompatibleProvider | None, str]:
    """返回 (provider, 不可用原因)。第二个值只有 provider 为 None 时有意义。"""
    provider_id = (config.LLM_PROVIDER or "").strip().lower()
    if provider_id in ("", "off"):
        return None, "未启用大模型（XIYUE_LLM_PROVIDER=off），使用服务端规则导演"

    preset = find_preset(provider_id)
    if preset is None:
        return None, f"未知的 provider：{provider_id}（可选 {', '.join(['deepseek', 'openai', 'qwen', 'moonshot', 'custom'])}）"

    base_url = (config.LLM_BASE_URL or preset.base_url).strip()
    if not base_url:
        return None, f"{provider_id} 未配置 baseUrl（XIYUE_LLM_BASE_URL）"
    if not config.LLM_API_KEY:
        return None, "未配置模型密钥（XIYUE_LLM_API_KEY）"

    model = (config.LLM_MODEL or preset.default_model).strip()
    return (
        OpenAICompatibleProvider(
            provider_id=provider_id,
            base_url=base_url,
            api_key=config.LLM_API_KEY,
            default_model=model,
            timeout=config.LLM_TIMEOUT,
            temperature=config.LLM_TEMPERATURE,
            max_tokens=config.LLM_MAX_TOKENS,
            transport=transport,
        ),
        "",
    )
