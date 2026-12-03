"""供应商预置。

一套 OpenAI 兼容协议覆盖 DeepSeek / OpenAI / 通义 / Kimi / 自建网关，
差异只落在「地址 + 默认模型 + 少量能力」这三件事上，因此**不为每家写一个 Provider**。

新增一家 = 这里加一条记录（或在 .env 里用 custom 直接填地址），不动请求/解析代码。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Mapping, Sequence


@dataclass(frozen=True)
class PresetModel:
    id: str
    label: str


@dataclass(frozen=True)
class ProviderPreset:
    id: str
    label: str
    base_url: str
    default_model: str
    models: Sequence[PresetModel] = field(default_factory=tuple)
    # 是否支持 tools / tool_choice（决定走工具调用还是 JSON 文本协议）
    tool_calling: bool = True
    # 少数网关不认 stream_options，非流式请求用不到，先留着给扩展
    note: str = ""


PRESETS: Mapping[str, ProviderPreset] = {
    p.id: p
    for p in (
        ProviderPreset(
            id="deepseek",
            label="DeepSeek",
            base_url="https://api.deepseek.com/v1",
            default_model="deepseek-chat",
            models=(
                PresetModel("deepseek-chat", "deepseek-chat（通用，支持工具调用）"),
                PresetModel("deepseek-reasoner", "deepseek-reasoner（推理型，不支持工具调用）"),
            ),
            note="reasoner 不支持 tools，选了它本服务会自动降级为 JSON 文本协议。",
        ),
        ProviderPreset(
            id="openai",
            label="OpenAI",
            base_url="https://api.openai.com/v1",
            default_model="gpt-4o-mini",
            models=(PresetModel("gpt-4o-mini", "gpt-4o-mini"), PresetModel("gpt-4o", "gpt-4o")),
        ),
        ProviderPreset(
            id="qwen",
            label="通义千问（DashScope 兼容模式）",
            base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
            default_model="qwen-plus",
            models=(PresetModel("qwen-plus", "qwen-plus"), PresetModel("qwen-max", "qwen-max")),
            note="必须是 compatible-mode 路径才是 OpenAI 兼容协议。",
        ),
        ProviderPreset(
            id="moonshot",
            label="Kimi / Moonshot",
            base_url="https://api.moonshot.cn/v1",
            default_model="moonshot-v1-8k",
            models=(PresetModel("moonshot-v1-8k", "moonshot-v1-8k"),),
        ),
        ProviderPreset(
            id="custom",
            label="自定义（OpenAI 兼容）",
            base_url="",
            default_model="",
            note="任意兼容网关：本地 vLLM / Ollama / 内网代理，填 Base URL + Key + 模型名即可。",
        ),
    )
}


def find_preset(provider_id: str) -> ProviderPreset | None:
    return PRESETS.get((provider_id or "").strip().lower())


def list_presets() -> list[dict]:
    return [
        {
            "id": p.id,
            "label": p.label,
            "baseUrl": p.base_url,
            "defaultModel": p.default_model,
            "models": [{"id": m.id, "label": m.label} for m in p.models],
            "toolCalling": p.tool_calling,
            "note": p.note,
        }
        for p in PRESETS.values()
    ]
