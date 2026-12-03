# CLAUDE.md

本项目的协作约定、代码地图、验证命令与已知坑，全部维护在 **[AGENTS.md](./AGENTS.md)**。

任何 AI 助手（Claude Code / Codex / WorkBuddy）接手本项目，请先完整阅读 `AGENTS.md`，不要另立一套假设。

要点速览：

- 后端 `app/`（FastAPI，零第三方依赖），前端 `web/`（Vue3 + Vite + TS），旧前端 `static/`（只读回滚用）
- 改完必须跑：`powershell -ExecutionPolicy Bypass -File scripts\verify.ps1`（全绿才算完成）
- 启动：`scripts\serve.cmd`（默认 http://127.0.0.1:8099）
- 铁律：密钥只进 `.env`；不引第三方 HTTP 库；不改 `static/*.html`
- 判断归模型，形状归代码 —— 改行为优先改提示词（`app/prompt_store.py`）
