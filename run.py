"""服务入口：`python run.py` 直接起服务。

不用 `uvicorn app.api:app` 记忆参数，是因为 Windows 下经常在别的目录启动，
相对导入会失败 —— 这里先把项目根塞进 sys.path，再把编码固定成 utf-8，
省掉「中文日志在 GBK 控制台炸掉」这类无关噪音。
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass

import uvicorn  # noqa: E402

from app import config  # noqa: E402


def main() -> None:
    print(f"[{config.SERVICE_NAME}] http://{config.HOST}:{config.PORT}  docs=/docs")
    state = config.llm_state()
    print(
        f"[llm] provider={state['provider']} configured={state['configured']} "
        f"model={state['model'] or '-'} mock={state['mock']}"
    )
    if not state["configured"] and not state["mock"]:
        print("[llm] 未配置密钥 → 使用服务端规则导演（离线可用）。配置方式见 .env.example")
    uvicorn.run("app.api:app", host=config.HOST, port=config.PORT, reload=False, log_level="info")


if __name__ == "__main__":
    main()
