# OFD 阅读器 · 公文沉浸式阅读后台（xiyue-agent）

把「给公文加特效」从人工操作变成**后台自动判断**：前端只发「段落 + 阅读角色」，后台完成
文种识别 → 要素抽取 → 技能匹配 → 模型编排 → 参数校验 → 场景 XML，返回一份可直接上台的剧本。

前端（`web/`，Vue 3 + Vite + TS 工程）不再持有任何 apiKey，也不再自己拼提示词。
旧的 `static/*.html` 保留可访问，用于对照与回滚；`web/dist` 不存在时后端会自动回落到它们。

> 前端是独立工程，改完要构建：`cd web && npm run build`。详见 `web/README.md`。

---

## 快速启动

```bash
cd D:\webstorm\xiyue-agent
python run.py            # 默认 http://127.0.0.1:8099
```

- 页面：<http://127.0.0.1:8099/>
- 接口文档：<http://127.0.0.1:8099/docs>
- **不配密钥也能跑**：引擎落到服务端规则导演，12 幕 / 22 秒，整条链路完整。

接真模型（密钥只进服务端）：

```bash
cp .env.example .env
# .env 里填：
#   XIYUE_LLM_PROVIDER=deepseek
#   XIYUE_LLM_API_KEY=sk-xxxx
#   XIYUE_LLM_MODEL=deepseek-chat
python run.py
```

> 依赖只有 fastapi / uvicorn / pydantic（`requirements.txt`）。模型调用用标准库 urllib，
> 不引 requests / httpx —— 部署环境常常装不了额外包。

---

## 为什么单独做一个后台

| 问题 | 放在前端的后果 | 后台的做法 |
|------|----------------|------------|
| 密钥 | 存 localStorage，任何脚本/扩展可读 | 只在 `.env`，浏览器永远拿不到 |
| 技能清单 | 前端硬编码，模型可能编出 `explode` 这种 id | 服务端注册表收口，模型只能从 16 个 id 里选 |
| 参数 | 模型给「强度 9 / 时长 99999ms」，播放器抖出纸面 | 每个技能声明区间，越界一律夹取并记账 |
| 稳定性 | 模型超时/胡编 → 页面白屏 | 三级降级：工具调用 → JSON 协议 → 规则导演 |
| 可追溯 | 不知道这幕是谁配的、改过什么 | `engine` / `fixes` / `rejected` 全量返回 |

---

## 目录

```
xiyue-agent/
├── run.py                      启动（固定 utf-8 输出，避免 GBK 控制台炸中文日志）
├── .env.example                模型与服务配置样例
├── app/
│   ├── config.py               配置读取（自带 .env 加载，零依赖）
│   ├── api.py                  HTTP 契约层（5 个接口 + 静态前端）
│   ├── llm/
│   │   ├── transport.py        HttpTransport 接口 / urllib 实现（直连，绕代理）/ FakeTransport
│   │   ├── provider.py         OpenAI 兼容 Provider（全服务唯一一份请求+解析代码）
│   │   ├── presets.py          DeepSeek / OpenAI / 通义 / Kimi / 自定义 预置
│   │   ├── factory.py          配置 → Provider
│   │   └── mock.py             假模型（真实格式响应，内含 4 类故意错误）
│   ├── skills/
│   │   ├── registry.py         16 个技能：参数区间 / 抽取 regex / 渲染规格（原语·成本·退化）
│   │   └── guard.py            剧本守护：校验 → 修补 → 排序 → 时长校准
│   └── pipeline/
│       ├── document.py         文种判定 + 要素抽取 + 段落打标（确定性规则）
│       ├── rules.py            离线规则导演（按标签打分选技能，含角色权重）
│       ├── director.py         编排调度（工具调用 / JSON / 规则 三条路径）
│       ├── command.py          自然语言微调（"让第三段闪烁起来"）
│       └── xml.py              场景 XML 生成
├── docs/skill-decision-table.md 技能决策表：原语词表 / 退化链 / 节奏约束 / 能力协商
├── static/index.html           前端（复用 demo 的版式与播放器，编排改走后端）
└── tests/                      4 个自检脚本 + 截图
```

---

## 参考 AI-D 的封装方式

AI-D 的 `agent-runtime/src/llm` 把「多厂商」压成「一份实现 + 一份 preset」，这里原样搬过来：

| AI-D（TypeScript） | 本项目（Python） | 保留的关键设计 |
|---|---|---|
| `base/httpClient.ts` 的 `HttpTransport` | `llm/transport.py` 的 `HttpTransport` | 依赖倒置，测试注入 `FakeTransport` 不发网络 |
| 同上，`ProxyHandler` 相关注释 | `UrllibTransport` 用空 `ProxyHandler` | **必须直连**：走系统代理会把「端口没监听」伪装成 502 |
| 同上，`reasonFromBody()` | `reason_from_body()` | 从 `{"error":{"message"}}` / `{"detail"}` 里抠出人话 |
| `openai/OpenAICompatibleProvider.ts` | `llm/provider.py` | 单一实现 + `build_body` / `auth_headers` / finish_reason 归一化 |
| `presets.ts` | `llm/presets.py` | 新增厂商 = 加一条记录，不写新类 |
| `factory.ts`（显式 baseUrl/model 覆盖 preset） | `llm/factory.py` | 同一份代码连 DeepSeek 还是内网网关 |
| `FakeTransport` | `FakeTransport` | 回归解析层而不触网 |

额外补的一件事：AI-D 是「前端 Agent 运行时」，编排在浏览器；这里把**技能校验**也搬到服务端，
模型只能通过 `add_scene` 工具提案，能不能上台由 `guard.py` 决定。

---

## 编排链路

```
段落 + 角色
   │
   ├─ document.py：文种 / 数据 / 时限 / 主体 / 风险  ← 确定性规则，日志里的数字都是真的
   │
   ├─ ① llm-tools：模型逐幕调用 add_scene，服务端每次回执（接受 / 拒绝 + 原因）
   │       └ 模型编错技能当场就知道，可在同一轮里改
   ├─ ② llm-json：网关不支持 tools 时退回 JSON 文本协议（reasoner 类模型走这条）
   └─ ③ rule：无密钥 / 超时 / 解析失败 / 一幕都没给 → 规则导演
   │
   └─ guard.py 守护层（三条路径共用）
        ├ 段落越界 / 未知技能 → 退回，计入 rejected
        ├ target 不在原文 → 按其技能 regex 重新抽，抽不到则清空或降级技能
        ├ intensity / dur / hold → 夹到技能声明区间
        ├ 同段 + 同技能 + 同落点 → 合并（同段两个不同重点用同一手法是内容需要，不算重复）
        ├ 技能选择不做配额轮换：同类内容同类演，只有「客户端画不出来」才沿退化链换
        ├ 幕数 > 14 → 按优先级裁中间幕（保首末）
        ├ 总时长 < 22s / > 40s → 补 hold、推 dur / 压缩裁剪
        └ 幕数 < 8 → 用规则幕按段落位置补齐（不追加到末尾，避免乱序）
```

每条修补都写进响应的 `fixes`，前端日志会逐条打出来 —— 不掩盖模型的问题，也不让一次幻觉毁掉整场演出。

技能库 16 个：`reveal slide rotate3d blink glow typewriter scan marker countup decode stamp wave glitch shake spotlight chroma`，
每个都带 `intensity / dur / hold` 区间、`needsTarget` 标记和抽取目标的 regex（见 `GET /api/skills`）。

---

## 分步编排（后台工作台 `/admin`）

`/api/analyze` 是「一口气跑完」的便捷入口；工作台走的是**拆开跑**的那条路，一步一个产物：

```
载入文档(代码) → 判类型·定主题 → 拆结构·定关键点 → 定幕数·定每幕演什么 → 逐幕编排 → 守护与交付(代码)
```

| 步骤 | 它回答的问题 | 谁在做 |
|------|--------------|--------|
| ingest | 有多少段、每段在第几页、文本对象有哪些 | 代码，只读原文 |
| classify | 这是什么文件、主题是什么、要谁做什么、用什么语气 | 模型 |
| outline | 文件由哪几块组成，每块里哪几个字真正改变效力（逐字原文 + 权重 + 理由） | 模型 |
| plan | 分几幕、每幕覆盖哪些段落、是否必演、给多少时间（**还不选特效**） | 模型 |
| perform | 每幕用哪个手法、作用在哪几个字、字幕说什么、为什么 | 模型 |
| guard | 技能与落点是否成立、按客户端能力裁剪、生成 XML | 代码 |

设计上只有一条规矩：**判断归模型，形状归代码**。
代码不按文种、段落类型写分支，只做三件事——把上一步产物交给下一步、校验返回的形状、落盘。
所以「这份文件是什么、演几幕、用哪个手法」全部由提示词决定，改提示词就换行为，不用改代码。

流程本身就是数据，存在 `pipelines/performance.json`（首次运行时从内置默认生成）：

```jsonc
{
  "stages": [{
    "id": "classify", "name": "判类型 · 定主题", "kind": "llm",
    "prompt": "……只输出 JSON：{output}",   // {output} 会被下面的 output 替换
    "output": "{\"docType\":\"\",\"theme\":\"\",\"purpose\":\"\"}",
    "required": ["docType", "theme", "purpose"],
    "context": ["doc", "artifacts", "catalog"],  // 这一步能拿到什么
    "model": "", "temperature": null, "enabled": true
  }]
}
```

增删步骤、改顺序、改提示词都在工作台里做，保存即生效，**不需要重启服务**。

模型的调用方式也刻意做得很窄：每个 llm 步骤就是**一次** `chat` 调用
（system = 该步提示词，user = 上下文 + 输出形状），返回不合法 JSON 或缺少必填字段时，
服务端把错误原样告诉模型再要一次（最多两轮），仍不合格就让这一步失败并保留现场——
不猜、不补、不静默改写。每步的模型、温度、耗时、输入/输出 token、尝试轮次、原始返回都在右栏可见。

产物落 `var/jobs/<jobId>/`：`job.json` 是现场，`artifacts/<step>.json` 是各步产物，
`artifacts/<step>.raw.txt` 是模型原话，`output/scene.xml` 是最终交付物。
人工改过某一步的产物后，只往下游重跑即可，前面的 token 不白花。

## 首页阅读与编排

- **左侧目录**从当前文档的章节标题生成。点击标题翻到原文页并高亮标题，没有章节标题时按页导航。全屏阅读同样提供目录。
- **当前页批注**随纸页自动显示。首页的立体卡片通过引线指向原段，并高亮相关词句。全屏阅读在右栏展示当前页内容。责任主体与时限来自原文规则匹配，跨页段只显示当前页实际出现的字段。
- **右侧编排台**顶部固定开始编排、进度、失败重试和全篇播放。生成后打开剧本并等待播放。点击幕行定位原文，点 ▶ 试演单幕，切换效果会立即在纸面试演。强度、时长和 AI 修改可在单幕中展开。

用示例公文检查时，可以先从目录点「四、时间安排」，观察翻页、高亮和自动批注，再到右栏编排并切换一幕的效果。画面状态和与排版引擎的对接见 [设计契约](design-contract.md#十八目录和批注留在原文纸面)。

2026-12-04 的 Three.js 翻页样片收到卡顿反馈，当前工作区已恢复轻量目录定位并移除对应依赖。性能修正和后续段落聚焦方案的进度见 [T-007](docs/TASKS.md#t-007-首页-webgl-翻页样片与性能修正)。

## 修订层：连续对话 / 定向重试

流水线负责从零到一，修订层负责从一到好。它挂在 Job 上，不改六段执行逻辑：

- **连续对话**：`POST /api/jobs/{id}/chat`，每轮带着最近 8 轮历史继续改，不从头猜；
- **定向重试**：`POST /api/jobs/{id}/scenes/{scene}/retry`，只重写指定幕/段，其余幕逐字节不动，自动刷新守护段与 XML；
- **撤销**：`POST /api/jobs/{id}/conversation/{turnId}/revert`，按快照恢复改前产物；
- **可点选清单**：`GET /api/jobs/{id}/units`，给出每一幕/段的 ref、手法、落点与字幕。

接口契约、调用时序、错误码、UI 接入建议见 **[docs/INTEGRATION_REVISIONS.md](docs/INTEGRATION_REVISIONS.md)**。
交互侧（OFD 展示页）按这份文档接入即可，不需要改后端。

---

## 接口

| 方法 | 路径 | 用途 |
|------|------|------|
| GET | `/api/health` | 服务与模型状态（**不回传密钥**） |
| GET | `/api/providers` | 可选供应商预置 |
| GET | `/api/skills` | 技能库与参数区间 |
| GET | `/api/skills/capabilities` | 客户端可声明的渲染能力 + C 端推荐档位 |
| POST | `/api/analyze` | 分析文档 + 生成剧本 + 场景 XML |
| POST | `/api/analyze/stream` | 同上，但以 SSE 边跑边推事件（第几轮 / 工具 / 回执 / 守护）；最后一条 `result` 与 `/api/analyze` 响应完全一致 |
| POST | `/api/command` | 自然语言微调（改一幕 / 删除 / 整体调强度） |
| POST | `/api/scenes/xml` | 客户端改过剧本后重出 XML（共用同一份生成器） |
| GET | `/api/pipeline` | 编排流程定义（各步提示词、输出形状、上下文来源） |
| PUT | `/api/pipeline` | 保存流程定义（增删步骤 / 改提示词 / 调顺序） |
| POST | `/api/pipeline/reset` | 恢复内置流程 |
| POST | `/api/jobs` | 新建编排任务（载入文档，落好第一步产物） |
| GET | `/api/jobs` · `/api/jobs/{id}` | 任务列表 / 任务现场（各步状态 + 产物） |
| POST | `/api/jobs/{id}/stages/{sid}/run` | 单独跑一步；前序缺产物返回 409 |
| PUT | `/api/jobs/{id}/stages/{sid}` | 人工改写某一步产物 |
| GET | `/api/jobs/{id}/xml` | 取该任务的场景 XML |
| GET | `/api/jobs/{id}/units` | 可修订单元清单（幕/段、手法、落点） |
| GET · DELETE | `/api/jobs/{id}/conversation` | 修订对话历史 / 清空历史 |
| POST | `/api/jobs/{id}/chat` | 连续对话（阶段级修订） |
| POST | `/api/jobs/{id}/scenes/{scene}/retry` | 定向重试某一幕/某一段，自动重出 XML |
| POST | `/api/jobs/{id}/conversation/{turnId}/revert` | 撤销某一轮修订 |

`POST /api/analyze`

```jsonc
// 请求
{
  "docId": "ofd-2026-37",
  "paragraphs": [{ "k": "title", "t": "关于开展……的通知" }, { "k": "body", "t": "……" }],
  "role": "officer",          // leader | officer | public
  "engine": "auto"            // auto | rule | llm-json
}

// 响应（节选）
{
  "ok": true,
  "analysis": { "docType": "通知", "counts": { "数据": 3, "时限": 5, "主体": 6, "风险": 9 }, "paragraphs": [...] },
  "engine": "rule",           // llm-tools | llm-json | rule
  "scenes": [{
    "id": "s1", "p": 2, "skill": "reveal", "tag": "标题",
    "target": null, "text": "关于开展……的通知", "why": "命中「标题」，用标题揭示……",
    "intensity": 1.0, "dur": 1200, "hold": 628
  }],
  "fixes": [{ "sceneIndex": 11, "kind": "extend-duration", "detail": "总时长 21200ms 偏短，补到 22000ms" }],
  "rejected": [],
  "meta": { "model": "", "latencyMs": 4, "docType": "通知", "fallbackReason": "未启用大模型（XIYUE_LLM_PROVIDER=off）", "totalMs": 22000, "sceneCount": 12 },
  "xml": "<?xml version=\"1.0\" ... <performance ...>"
}
```

---

## 验证（全部通过）

```bash
python run.py &                                  # 先起服务

python tests/smoke.py            # 离线：三角色剧本逐幕打印，人眼核对编排合理性
python tests/mock_check.py       # 假模型：13 项
python tests/provider_check.py   # Provider 解析与错误转译：24 项
python tests/pipeline_check.py   # 分步编排：23 项（离线假模型，含依赖拦截与产物回写）
python tests/revision_check.py   # 修订层：34 项（定向重试只改一幕、多轮历史、回滚、错误边界）
python tests/http_check.py       # 接口契约（Python 3.12 环境）：含修订接口的路由与错误边界
python tests/capabilities_check.py # 能力协商 + textIds 契约：38 项（离线，无需起服务）
node   tests/browser_check.mjs   # 真实 Chrome + CDP：20 项
node   tests/console_probe.mjs   # 工作台：真浏览器跑全链并截图（SKIP_RUN=1 只看已有任务）
```

覆盖到的点：

- **假模型链路**：一份真实格式响应里混进「编造技能 explode / 不存在的 target / 强度 9 与 99999ms / 重复幕」，
  断言它们分别被退回、重抽、夹取、合并 —— 证明工具回执与守护层真的在跑，而不是被 mock 绕过。
- **接口契约**：三角色幕数 8~14、总时长 22~40s、首幕 reveal 末幕 stamp、所有 target 都能在原文里找到、
  XML 可被 `ElementTree` 解析且幕数与 JSON 一致、空文档返回 422 且 detail 是中文人话。
- **浏览器闭环**：页面连上后台、剧本来自 `/api/analyze`、XML 带 `generator=xiyue-agent/1.0`、
  点播放真跑、服务面板无任何密钥输入框、**把服务地址改成死端口后自动回退内置规则且不抛异常**、恢复后能回到后台。
- **分步编排**：六段能从零跑到 XML；前序没跑就跳着跑返回 409（依赖在接口层成立，不靠提示词自觉）；
  模型返回非 JSON 时会带着错误原因自纠一次并记录轮次；人工改写中间产物后，下游能基于新产物重跑。
- **修订层**：定向重试只改目标幕（其余幕逐字节比对相同）、段级重试只改目标段、第二轮确实带上第一轮要求、
  回滚恢复产物与 XML、越界/空要求在入口被拒绝且失败不留下成功轮次。

开发中修掉的真实缺陷（都已进回归）：

| 现象 | 根因 |
|------|------|
| 背景段「为期 3 个月」被数字滚动抓走 | `DATA_RE` 把「3 个」当关键数据 → 量词表收窄到带量纲的（万公里/%/万元…） |
| 「职责分工」段被判成故障闪断 | 「隐患」二字触发 glitch 的 cue → cue 收窄为「严禁/违规/未通风/瞒报」 |
| 硬时限幕被同类主幕挤掉 | 拆幕条件写成 `primary != countup` 时跳过 blink → 改为独立补幕 |
| 相邻重复幕被误换成别的技能、多演一幕 | 先去重再查相邻，顺序反了 |
| 模型只给 6 幕时总时长卡在 15 秒 | 补时长只补 hold 就停 → 继续把 dur 往技能上限推 |
| 补齐的幕跑到文档末尾，看起来像乱跳 | 追加改成按段落位置插入 |
| 工具层拒绝的调用「消失」 | `rejectedByTool` 没并进最终 `rejected` |
| 页面预览的 XML 丢了 engine 签名 | 前端又用本地模板覆盖了一遍 → 后端给了就直接用 |

---

## 接 C/C++ 的 OFD 阅读器

判断层（编排）和执行层（渲染）本来就是分开的：后端只产出**场景 XML**，谁来播放由执行方决定。
所以接 C 端不是「把前端翻写成 C」，而是**用 C 写一个新的执行器**，消费同一份 XML。

| 工作 | 量级 | 说明 |
|---|---|---|
| 调 `POST /api/analyze` 拿 XML | 小 | libcurl / WinHTTP 一次 POST，`.env` 与模型密钥留在服务端 |
| 实现 16 个 `effect` 的渲染 | **主要工作量** | 现在是浏览器 CSS 动画，C 端要在 OFD 版式层上重做：逐字变换、文字重排、时序驱动 |
| 时序调度 | 小 | 按 `duration / hold / stagger` 排一个定时器队列即可 |

三种接法，按分发方式选：

| 方案 | 形态 | 适用 |
|---|---|---|
| **A 进程外 HTTP** | 阅读器启动时探活 `127.0.0.1:8099/api/health`，编排走网络、渲染在本地 | 本机或内网部署，最省事 |
| **B 子进程托管** | 阅读器随包带 python 服务，自己拉起、读 stdout 拿端口、退出时回收 | 客户端交付、不想让用户另装服务 |
| **C 离线 XML 打包** | 服务端预生成 XML，作为 OFD 附件写入包内，阅读器只读 XML 不联网 | 要分发 OFD 文件。**专利里「场景文件驱动播放」就是这个形态** |

C 方案值得优先考虑：OFD 一旦要发给别人，就不该要求对方终端能调模型。
**编排发生在制作端，播放发生在阅读端** —— 这正是 `buildXml()` 直接产出的东西。

### C 端能力核查结论（已按 `trueofdEdit_Qt5` 源码核实）

| 能力 | 结论 | 源码依据 |
|---|---|---|
| glyphBoxes | 逐字位置有；真实轮廓框需封装 `cachePath[i].boundingRect()` | `textinfo.cpp:552-603,1319-1322` |
| textInterp | 有（改字 + 启发式重排，非真 advance） | `CTextInfo::SetNewText`, `textinfo.cpp:1512-1560` |
| clipRegion | 有（离散魔数效果） | `CTextInfo::m_iTextCilp`, `textinfo.cpp:1735-1830` |
| particleLayer / layerBlend / pageDim | 无独立层，需新增 `QGraphicsItem` 叠层 | 有 `QGraphicsTextItem` 叠层先例 `pageitemview.cpp:484-500` |
| fullRepaint | 全项目无 `update(rect)`，改一字重画整页 | `OfdPage.cpp:867-1136`、`pageitemview.cpp:1376-1382` |

按这份能力协商后，可演技能收敛为 8 个：
`reveal / slide / blink / glow / scan / marker / countup / shake`。
C 端已有 27 种手工特效、走 `ChildViewer::OnAnimation`（`ChildViewer.cpp:989-1141`），
但它是 QTimer 硬编码间隔 + 计数自停，没有 duration/hold/stagger；需要新增调度层。
⚠️ `iFlag=0` 会把特效写回 OFD 文件（`ChildViewer.cpp:1290-1315`），只读预览必须传 `iFlag=1`。

### 技能决策表（先看这份再写渲染器）

[`docs/skill-decision-table.md`](docs/skill-decision-table.md) 是后端 AI、HTML 验证器、C 端渲染器的共同依据：

- **11 个渲染原语**：客户端只需实现这些原语 + 一条缓动曲线，就能吃下全部 16 个技能，不必逐 id 写渲染代码
- **16 条渲染规格**：每个技能声明 `primitives / cost / requires / degradeTo / avoid`，`GET /api/skills` 直接返回
- **退化链**：缺能力时逐级降级，全部收敛到 `slide`（导入时自检，配错直接抛错）
- **节奏约束与能力协商**：先裁能力再排节奏，裁剪后必须重排时长

### 场景 XML 契约（`contract="1.2"`）

```xml
<performance docId="ofd-2026-37" docType="通知" role="officer" page="1"
             total="22.0s" profile="full" maxIntensity="1.30"
             contract="1.2" generator="xiyue-agent/1.2">
  <scene id="s3" page="1" paragraph="6" textIds="tb-12" pLen="65" effect="blink"
         duration="1200" hold="628" stagger="34" intensity="1.00" tag="时间节点">
    <text><![CDATA[……应当于 3 个月内完成……]]></text>
    <target charStart="50" charEnd="57" byteStart="150" byteEnd="165"><![CDATA[为期 3 个月]]></target>
    <reason><![CDATA[命中「为期 3 个月」这一时限]]></reason>
  </scene>
</performance>
```

| 字段 | 用途 |
|---|---|
| `paragraph` | 段落序号（0 基），对应请求里 `paragraphs` 的下标 |
| `pLen` | 该段文本长度（码点）。**客户端先比对自己手上的段落长度，不一致说明文本被清洗过，偏移作废，回退子串查找** |
| `effect` | 技能 id，客户端要有一份 id→实现表；不认识的 id 应跳过该幕，不要崩 |
| `duration / hold / stagger` | 动效时长、停留、逐字间隔（ms） |
| `target` + `charStart/charEnd` | 作用片段的码点区间（相对归一化后的段落文本） |
| `target` + `byteStart/byteEnd` | 同一片段的 UTF-8 字节区间，给按字节切分文本的 OFD 实现用 |
| `scene.textIds` | **OFD 文本对象 ID 列表**（逗号分隔），C 端特效真正该挂的目标。传了 `textObjects` 才有；一句被切成多个 TextObject 时会给出多个 id |
| `profile / maxIntensity` | 能力协商档位（full/reduced/minimal）与允许的最大强度，根元素上 |

请求侧新增两个字段：

```jsonc
{
  "paragraphs": [...],
  "capabilities": { "glyphBoxes": false, "textInterp": true, "clipRegion": true,
                    "layerBlend": false, "particleLayer": false, "pageDim": false,
                    "fullRepaint": false, "minFrameMs": 16, "lowEnd": false },
  "textObjects": [{ "id": "tb-12", "text": "2026 年 12 月 31 日前", "page": 1, "para": 6 }]
}
```

不传 `capabilities` = 全 16 技能（老行为不变）。C 端可按 `GET /api/skills/capabilities` 返回的
`recommendedCppProfile` 起步。协商在**生成时**完成：模型工具 enum、提示词目录、规则候选集都只含
可演技能，守护层再做一次兜底降级；裁剪后仍会重排时长，不会留下空洞。

响应 `meta.negotiation` 回传 `allowed / mapping / drops / profile / maxIntensity`，
`fixes` 里每幕降级都记为 `capability-degrade`。

偏移由后端算好（`app/pipeline/xml.py:locate_target`），**不要在 C 端自己做中文子串匹配**：
OFD 里文本常按字形或字节切分，`strstr` 拿到的是字节位置，直接当字符下标用必错。
注意后端会 `strip()` 段落首尾空白，偏移以归一化后的文本为基准，这也是给出 `pLen` 供校验的原因。

版本协商：客户端读 `contract`。1.1→1.2 全是 additive 属性，认 1.0/1.1 的实现忽略即可向后兼容；
认不出的 effect 只跳过该幕。**但 C 端不能忽略 `textIds`**：它才是文本对象 ID，字符偏移在 OFD 里
不能直接拿来挂特效。

### 部署提醒

- 默认端口 **8099**（8011 已被本机 nginx 的白板站点占用，故让开；改端口只动 `XIYUE_PORT`）。
- 服务默认只绑 `127.0.0.1`，C 端在同机可直接连。跨机部署须改 `XIYUE_HOST` 并加鉴权
  —— 现在 CORS 只放行本机来源、`allow_headers` 只有 `Content-Type`，带自定义头要先放开。
- 编排耗时：规则导演 ~200ms，接真模型 2~8s。C 端不要在主线程同步等，用工作线程 + 超时
  （建议 15s）并在超时后按「无特效」或本地规则继续，别让阅读器卡住。

### 接真模型

只改 `.env`。`engine` 会变成 `llm-tools`；若模型不支持 tools（如 `deepseek-reasoner`），
自动落到 `llm-json`；两者都失败回退 `rule`，响应里 `meta.fallbackReason` 说明原因。


### 已知边界

- 服务无鉴权，定位是本机/内网单实例；对外暴露需自行加网关鉴权。
- 未接真实模型密钥时，工具调用链路由假模型（真实格式响应）验证；真实网关的差异（如个别网关
  不支持 `tool_choice`）尚未实测。
- 前端 `static/index.html` 由 demo 复制而来，保留浏览器内置规则作为**离线兜底**（后端不可达时用），
  两份规则会随时间漂移，正式环境建议只保留后端一条路径。

---

本方案为产品设计参考，具体实施请结合公司合规与法务要求确认。
