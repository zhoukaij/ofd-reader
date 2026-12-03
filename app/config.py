"""服务配置。

原则：**密钥只活在服务端进程里**。
前端不再持有 apiKey / baseUrl，也就没有「把 Key 存进 localStorage」这个泄露面；
浏览器只跟本服务说话，本服务再按这里的配置去连上游模型。
"""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "static"

SERVICE_NAME = "xiyue-agent"
VERSION = "1.0.0"


def _load_dotenv(path: Path) -> None:
    """读 .env（没有 python-dotenv 也不额外装依赖）。

    只填**尚未设置**的环境变量，保证「命令行显式 export」永远优先于文件，
    否则调试时改了 .env 却盖不掉上一条 shell 变量，会白查半小时。
    """
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv(ROOT / ".env")


def _env(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


def _flag(name: str) -> bool:
    return _env(name).lower() in ("1", "true", "yes", "on")


# ---- 模型接入 ----
# off       : 只跑服务端规则导演（离线可用，零密钥）
# deepseek / openai / qwen / moonshot / custom
LLM_PROVIDER = _env("XIYUE_LLM_PROVIDER", "off").lower()
LLM_BASE_URL = _env("XIYUE_LLM_BASE_URL")
LLM_API_KEY = _env("XIYUE_LLM_API_KEY")
LLM_MODEL = _env("XIYUE_LLM_MODEL")
LLM_TIMEOUT = float(_env("XIYUE_LLM_TIMEOUT", "90"))
LLM_TEMPERATURE = float(_env("XIYUE_LLM_TEMPERATURE", "0.35"))
LLM_MAX_TOKENS = int(_env("XIYUE_LLM_MAX_TOKENS", "4096"))

# 无密钥时用来验证「工具调用 → 参数校验 → 修补」整条链路的假模型。
# 它的输出里故意混进非法 skill 与不存在的 target，守护层必须把它们修掉。
MOCK_LLM = _flag("XIYUE_MOCK_LLM")

# ---- 服务 ----
HOST = _env("XIYUE_HOST", "127.0.0.1")
PORT = int(_env("XIYUE_PORT", "8099"))
# 允许跨域的前端源；留空表示只允许同源（本服务自己托管 static/ 时无需跨域）
CORS_ORIGINS = [o.strip() for o in _env("XIYUE_CORS_ORIGINS", "").split(",") if o.strip()]


def llm_state() -> dict:
    """给 /api/health 用的模型态摘要（**绝不回传密钥**）。"""
    return {
        "provider": LLM_PROVIDER,
        "configured": bool(LLM_API_KEY) and LLM_PROVIDER not in ("", "off"),
        "model": LLM_MODEL or "",
        "mock": MOCK_LLM,
        "timeoutSec": LLM_TIMEOUT,
    }
