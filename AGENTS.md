# AGENTS.md — OFD 阅读器 · 公文沉浸式阅读后台

> 本文件是 **Codex 与 WorkBuddy 共用的唯一事实来源**。任何 AI 接手本项目，先读完本文件再动手。
> 人改代码也遵守同样约定，避免两个 AI 各按各的假设改。

## 一、这个项目是什么

把「给公文加阅读特效」从人工操作变成后台自动判断：

```
前端只发「段落 + 阅读角色」
   → 后端：文种识别 → 要素抽取 → 技能匹配 → 模型编排 → 参数校验 → 场景 XML
   → 返回一份可直接上台的剧本
```

- **后端**：Python 3.12 + FastAPI，`app/`，`python run.py` 起服务（默认 `127.0.0.1:8099`）
- **前端**：Vue 3 + Vite + TS，`web/`，构建产物 `web/dist`
- **旧前端**：`static/*.html`（单文件、零依赖），**保留用于对照与回滚，不要删**；`web/dist` 不存在时后端自动回落
- **技能库**：16 个（reveal / slide / rotate3d / blink / glow / typewriter / scan / marker / countup / decode / stamp / wave / glitch / shake / spotlight / chroma）

## 二、动手前必读（按顺序，别跳）

| 文档 | 作用 |
|---|---|
| **`docs/TASKS.md`** | **需求台账：「这次改什么、做到哪」从这里认领任务。没读到任务就别动手。** |
| `README.md` | 架构、编排链路、全部接口契约、验证清单 |
| `design-contract.md` | 特效融合方案与设计 token（改配色/动效必读） |
| `docs/INTEGRATION_REVISIONS.md` | 修订层（对话 / 定向重试 / 撤销）的接口时序 |
| `docs/skill-decision-table.md` | 技能决策表：原语词表 / 退化链 / 节奏约束 |

**接手一个任务的正确顺序**：读本文件 → 读 `docs/TASKS.md` 找到要做的条目 → 按条目里写的「范围」看那几个文件 → 动手 → 跑验证 → 更新台账状态。
**如果 TASKS.md 里没有这条需求**，先跟用户确认，不要自己发明要做什么。

## 三、三条铁律（违反即返工）

1. **密钥只进 `.env`，永不进代码 / 前端 / 日志。** `app/config.py` 已是唯一读取处；`/api/health` 只回状态不回密钥。
2. **后端零第三方依赖。** 只允许 fastapi / uvicorn / pydantic。模型调用走标准库 `urllib`（`app/llm/transport.py`），
   **不要引入 requests / httpx / openai SDK** —— 部署环境常常装不了包，这是硬约束。
3. **不改 `static/*.html`**，除非任务明确要求。新功能一律做在 `web/`，旧文件是回滚兜底。

## 四、启动与验证（改完必须跑第 2 条）

```powershell
# 1. 起后端（前台，Ctrl+C 停）
scripts\serve.cmd
# 或：python run.py

# 2. 离线验证门禁 —— 全绿才算改完（约 20 秒）
powershell -ExecutionPolicy Bypass -File scripts\verify.ps1

# 3. 需要服务在跑时才加的测试
powershell -ExecutionPolicy Bypass -File scripts\verify.ps1 -Full

# 4. 前端单独跑
cd web
npm run typecheck     # vue-tsc
npm test              # vitest，54 个用例
npm run build         # 含 sync-assets + typecheck + vite build
```

**基线状态（2026-12-03 实测）**：后端 6 套离线测试全绿；前端 typecheck 通过、vitest 54/54 通过。

> 前端 `npm run build` 会先跑 `node ../tools/sync-assets.mjs`（把 OFD 排版资源同步到 `web/public`）。
> 只跑 `vite build` 而不跑 sync，会出现资源 404 —— 需要快速验证时用 `npm run build:fast` 但**不要用它当完成标准**。

## 五、代码地图（改哪里找这里）

```
app/
  api.py            HTTP 契约层：5 个基础接口 + jobs 编排 + revisions 修订；静态前端挂载
  config.py         配置读取（自带 .env 加载，零依赖）；llm_state()
  prompt_store.py   提示词/流程定义的读写与版本
  llm/
    transport.py    HttpTransport 接口 + urllib 实现（必须直连，空 ProxyHandler）+ FakeTransport
    provider.py     OpenAI 兼容 Provider（全服务唯一一份请求+解析代码）
    presets.py      DeepSeek / OpenAI / 通义 / Kimi / 自定义 预置
    factory.py      配置 → Provider
    mock.py         假模型（真实格式响应，内含 4 类故意错误，用于回归守护层）
  skills/
    registry.py     16 个技能：参数区间 / 抽取 regex / 渲染规格
    guard.py        剧本守护：校验 → 修补 → 排序 → 时长校准
    capabilities.py 客户端能力协商与退化链
  pipeline/
    document.py     文种判定 + 要素抽取 + 段落打标（确定性规则，不用模型）
    rules.py        离线规则导演（按标签打分选技能，含角色权重）
    director.py     编排调度（llm-tools / llm-json / rule 三条路径）
    command.py      自然语言微调
    revisions.py    连续对话 / 定向重试 / 撤销
    xml.py          场景 XML 生成

web/src/
  api/              http.ts（fetch 封装）、types.ts（与后端共享类型）、index.ts（全部接口，含修订层）
  stage/            engine.js（舞台引擎：OFD 几何排版 + 时间轴）、stage.css、model/{typeset,spot,notes}.ts
  device/           engine.js（设备预览引擎）、device.css
  panel/            Panel.vue + panel.css（侧边面板样式）
  views/            ConsoleView（工作台）、StageView（演出）、DeviceView（设备）
  components/       StageHost.vue / ToastHost.vue
  components/console/
                    ArtifactPanel（产物查看）/ DocLauncher（文档载入）
                    RevisionPanel（修订 UI：幕列表 / 对话时间线 / 撤销，11KB）
                    StepList（分步编排）
  stores/           doc（文档与 job）/ session（会话与对话）/ ui（Pinia）
  lib/              doc.ts / effects.ts / keys.ts / theme.ts / demoScenes.ts / gongwen.ts（公文要素）
  router/           index.ts（/ 阅读器、/admin 工作台、/device 设备预览）
  styles/           tokens.css（设计 token，改配色看这里）

tests/              8 套验证（见第四节）
tools/              sync-assets.mjs（前端构建前置）、ofd_extract.py（OFD 抽取）、截图/探测脚本
```

**核心设计原则：判断归模型，形状归代码。**
代码不按文种/段落类型写分支，只做三件事：把上一步产物交给下一步、校验返回形状、落盘。
所以「这份文件演几幕、用哪个手法」由提示词决定 —— **改行为优先改提示词，不是改代码**。

## 六、本项目特有的坑（踩过，别再踩）

| 坑 | 现象 | 正确做法 |
|---|---|---|
| 系统代理 | localhost 请求返回 502，看着像服务没起来 | `transport.py` 用空 `ProxyHandler` **直连**；跑测试前可 `$env:HTTP_PROXY=""` |
| GBK 控制台 | 中文日志变乱码/抛异常 | `run.py` 已固定 utf-8；命令行加 `set PYTHONIOENCODING=utf-8` |
| pipelines 目录 | `pipelines/performance.json` 首次运行才生成 | 它是**运行时产物**，已 gitignore；改流程默认值要改 `app/prompt_store.py` 的内置默认 |
| var/jobs 变大 | 每跑一次任务落一份产物 | 已 gitignore；调试时可删 `var/` |
| 前端资源 404 | 直接用 `vite build` 后页面缺图 | 必须走 `npm run build`（含 `sync-assets.mjs`） |
| 根目录 `_*` 文件 | 大量 `_probe-*.mjs` / `_*.txt` 历史残留 | 已 gitignore，**新写临时脚本请放 `var/tmp/`**，不要污染根目录 |
| 中文文件名 | git 显示 `docs/婕斿嚭...` 乱码 | 仓库已设 `core.quotepath=false`；新建文件尽量用英文名 |

## 七、两个 AI 一起开发的规矩

**同一个仓库，靠 git 和交接记录协调，不靠默契。**

1. **`main` 永远保持可运行**。任何改动先开分支：`git switch -c feat/xxx` 或 `fix/xxx`。
2. **交接前必须做两件事**：
   - 跑 `scripts\verify.ps1` 全绿
   - `git commit` 并在信息里写清「改了什么 / 为什么 / 哪个测试覆盖」
3. **改共享契约要显式声明**：`app/api.py` 的路由或响应字段、`web/src/api/types.ts`、`app/skills/registry.py` 的技能参数区间
   —— 这些一改，另一端就可能连带失败。改完在 commit message 里加 `BREAKING:` 并同步更新 `README.md` 的接口表。
4. **不要让两个 AI 同时改同一个文件**。要并行就对不同分支/worktree；改同一个文件就串行，改完先提交再换手。
5. **临时探针统一放 `var/tmp/`**，不要散落在根目录（历史上已积了 316 个）。
6. **不确定就先读，不要猜**。这个项目的注释写得很密，`grep` 一遍再动手比凭空写快。

## 八、端到端跑一次（确认环境健康）

```powershell
scripts\serve.cmd                    # 窗口 A
# 窗口 B：
curl "http://127.0.0.1:8099/api/health"
curl "http://127.0.0.1:8099/api/skills"
# 浏览器打开 http://127.0.0.1:8099/         首页（阅读器）
#              http://127.0.0.1:8099/admin    工作台（分步编排）
```

不配密钥也能跑：引擎落到服务端规则导演，12 幕 / 22 秒，整条链路完整。
接真模型：`.env` 里填 `XIYUE_LLM_PROVIDER` / `XIYUE_LLM_API_KEY` / `XIYUE_LLM_MODEL`。
