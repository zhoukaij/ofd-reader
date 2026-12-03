# 修订能力对接说明（给 OFD 展示页 / 交互侧任务）

> 这份文档只讲**怎么接**，不讲后端内部怎么实现。前提：后端 `http://127.0.0.1:8099` 已启动，
> 六段编排流水线（`载入 → 判类型 → 拆结构 → 定幕数 → 逐幕编排 → 守护交付`）已经跑通。
> 本文对应的代码在 `app/pipeline/revisions.py`，接口在 `app/api.py`，回归在 `tests/revision_check.py`。

---

## 1. 这一层解决什么

流水线是「从零到一」，修订层是「从一到好」。它开放三件事给交互侧：

| 能力 | 用户动作 | 后端行为 |
|---|---|---|
| **连续对话** | 在同一份剧本上反复提要求（"再庄重一点""把第三段改快"） | 每轮都记入对话历史，下一轮带着历史继续改，不从头猜 |
| **定向重试** | 只对某一幕、甚至某一幕里的某一段不满意，"这个特效换掉" | **只重写这一幕**；其余幕逐字节不动；自动重跑守护段刷新 XML |
| **撤销** | "改错了，退回上一版" | 按 turnId 恢复改前产物（含 XML），对话时间线追加一条 revert 记录 |

一句话：**判断归模型，形状归代码，改哪里由用户说了算。**

---

## 2. 依赖的既有接口（先跑完这些）

```http
POST /api/jobs                              {docId, paragraphs, textObjects?, role}
GET  /api/jobs/{id}                         任务现场：各步状态/产物/raw/XML
POST /api/jobs/{id}/stages/{sid}/run        单步执行，body 可传 {"force": true}
GET  /api/jobs/{id}/xml                     场景 XML（契约 1.2）
```

新建 Job 后依次跑 `classify → outline → plan → perform → guard`；`ingest` 在建任务时自动完成。
**必须先跑完 `perform` 和 `guard`**，修订层的定向重试才有对象。

---

## 3. 新增接口总表

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/jobs/{id}/units` | 拿可点选的幕/段清单（UI 列表的数据源） |
| GET | `/api/jobs/{id}/conversation` | 拿多轮对话历史（时间线） |
| DELETE | `/api/jobs/{id}/conversation` | 清空历史（**不动产物**） |
| POST | `/api/jobs/{id}/chat` | 阶段级连续对话，或整段产物修改 |
| POST | `/api/jobs/{id}/scenes/{scene}/retry` | **定向重试**：只改一幕/一段 |
| POST | `/api/jobs/{id}/paragraphs/{p}/retry` | **按段落重编**：只重排这一段（1~3 幕） |
| POST | `/api/jobs/{id}/conversation/{turnId}/revert` | 撤销某一轮修订 |

所有响应都带 `ok: true`；失败一律 HTTPException，`detail` 是可直接展示给用户的中文。

---

## 4. 推荐接入时序（交互侧照这个做）

```
① 拉 units → 渲染「幕列表」，每幕可展开出「段列表」
② 用户点某一幕/某一段，输入要求（或选预设短语）
③ POST .../scenes/{scene}/retry   {instruction, segment?}      // 改一幕
③' POST .../paragraphs/{p}/retry  {instruction}                 // 改整段
④ 用返回的 job 刷新页面；用 turn.changes 高亮刚改过的字段
⑤ 用户再说一句（不指定幕）→ POST .../chat  {message}
⑥ 用户点「撤销」→ POST .../conversation/{turnId}/revert
⑦ 任何时候 GET conversation 渲染时间线
```

关键：**③ 返回里已经带完整 job 和刷新后的 XML，不需要再额外请求 `/api/jobs/{id}`**（想统一流程也可以再拉一次，幂等）。

---

## 5. 接口细节与示例

### 5.1 `GET /api/jobs/{id}/units`

```jsonc
{
  "ok": true,
  "jobId": "1202092057-98aa3d",
  "count": 6,
  "units": [
    {
      "index": 0, "ref": "s1", "paragraph": 2, "page": 1,
      "role": "任务", "skill": "blink", "tag": "硬时限",
      "target": "2026年12月31日前", "caption": "硬时限：年底前完成",
      "why": "决定各单位排期的硬约束",
      "segments": [
        { "index": 0, "ref": "s1.seg1", "kind": "scene",
          "paragraph": 2, "target": "2026年12月31日前", "skill": "blink",
          "caption": "硬时限：年底前完成", "intensity": 1.0, "dur": 1200, "hold": 500 }
      ]
    }
  ],
  "hint": "scene 参数可传 0 基下标或 ref（s1）；segment 同理（s1.seg1）。"
}
```

- `ref` 是本次产物里的定位句柄，**不是数据库主键**。流程重跑或幕序变化后必须重新拉这个接口刷新。
- `segments` 目前每幕一段（等于整幕）；后端已支持一幕多段的结构，交互侧按数组渲染即可，将来不需要改接口。
- `paragraph` / `page` / `target` 是语义校验用：提交前可比对，防止 ref 过期导致改错幕。

### 5.2 `POST /api/jobs/{id}/scenes/{scene}/retry`

```http
POST /api/jobs/1202092057-98aa3d/scenes/s2/retry
Content-Type: application/json

{"instruction": "这里太刺眼了，换成缓慢出现，时长拉到 2 秒", "segment": null}
```

- `{scene}` 可传 `s2`（与 XML 的 `<scene id="s2">` 一致）或 0 基下标 `1`。
- `segment` 可传 `0`（0 基）、`s2.seg1`；不传或 `null` = 整幕。
- 响应：

```jsonc
{
  "ok": true,
  "turn": {
    "id": "r120209185324a2", "at": "2026-12-02 09:15:33",
    "mode": "scene", "status": "done",
    "message": "这里太刺眼了……",
    "scope": {"stage":"perform", "sceneIndex":1, "segmentIndex":null,
              "sceneRef":"s2", "segmentRef":null},
    "summary": "第 2 幕；手法：blink → reveal；时长：1200 → 2000",
    "changes": [
      {"path":"scenes[1].skill","before":"blink","after":"reveal"},
      {"path":"scenes[1].dur","before":"1200","after":"2000"}
    ],
    "usage": {"promptTokens": 711, "completionTokens": 258, "totalTokens": 969},
    "model": "deepseek-chat", "attempts": 1, "latencyMs": 2831,
    "raw": "……模型原话（截断 8000 字）……",
    "snapshot": "revisions/r120209185324a2.json"
  },
  "job": { /* 完整任务现场，含 artifacts 与刷新后的 xml */ },
  "usable": true
}
```

**这一接口保证**：只有 `artifacts.perform.scenes[1]` 变化；其他幕的对象完全相同；`guard` 与 XML 自动重跑。
模型漏给字段时代码保留旧值（合并而非替换），所以"只换手法"不会顺手把字幕清空。
`skill` 必须来自技能目录、`target` 必须逐字存在于该段原文——不合格会带着问题再问一次（仍不合格就 502，**不写产物**），
避免模型编一个前端画不出来的 id（实测会编 `highlight`）直接进 `perform` 产物。

### 5.3 `POST /api/jobs/{id}/paragraphs/{p}/retry`（按段落重编）

```http
POST /api/jobs/1203131256-242d33/paragraphs/28/retry
Content-Type: application/json

{"instruction": "这一段不要只演一个数字，把时限和责任人各演一幕"}
```

- `{p}` 是 0 基段落号（与 `units[].paragraph` 一致）。
- 与「改一幕」的区别：一幕常常只盖住长段落里的一小句，而用户真正想改的往往是「这一段整体太平」；
  这一接口允许把这一段重排成 **1~3 幕**（一段里本来可能有两三个重点），但**不会删光**——一段一幕都没有，纸面读到那里就断了。
- 合并规则：其它段的幕**逐字节不动**；新幕按段落号插回原位置（这一段原先 0 幕时也不会被甩到片尾）。
- 响应形状与 5.2 相同，`turn.mode = "paragraph"`，`turn.scope` 里多了 `paragraph / replaced`：

```jsonc
{"mode": "paragraph",
 "scope": {"stage":"perform", "paragraph":28, "replaced":0, "sceneIndex":null},
 "summary": "第 28 段重排：0 幕 → 2 幕；marker=政府网站、政务新媒体等渠道、blink=及时公开专项行动进展"}
```

**这一接口保证**：`artifacts.perform.scenes` 里除该段外的对象完全相同；`guard` 与 XML 自动重跑；
模型给的 skill 必须来自技能目录、target 必须逐字存在于该段原文，否则带着问题再问一次（仍不合格就 502，不写产物）。

### 5.4 `POST /api/jobs/{id}/chat`（连续对话）

```http
POST /api/jobs/1202092057-98aa3d/chat
{"message": "整体语气再庄重一点", "stage": "perform", "propagate": false}
```

| 字段 | 说明 |
|---|---|
| `message` | 必填，1~1200 字。这一轮用户说了什么 |
| `stage` | 可选。默认 `perform`；可指定 `classify` / `outline` / `plan` / `perform` |
| `propagate` | 可选，默认 `false`。为 `true` 时自动重跑该步之后的所有步骤（会多花 token） |

- **不指定幕**就是改整段产物：模型拿到当前产物 + 最近 8 轮历史，输出修订后的完整 JSON。
- 改 `classify` / `outline` / `plan` 时，默认**不**自动重跑下游；交互侧要么提示用户"需要重跑后续步骤"，
  要么传 `propagate: true`。改 `perform` 不受影响（它后面只有代码段 guard，已自动刷新）。
- 历史里每轮只保留「用户要求 + 改了哪几个字段」，不回灌整份产物，所以连续改十几次也不会撑爆上下文。

### 5.5 `GET /api/jobs/{id}/conversation` / `DELETE`

```jsonc
{"ok": true, "jobId": "...", "count": 3, "turns": [ /* 见 5.2 的 turn */ ]}
```

- `status` 为 `done` / `error`。`error` 轮次也留着（审计用），但**没有改产物**。
- `mode` 为 `scene` / `stage` / `revert`。
- `DELETE` 只清历史，不改产物、不删快照。适合"重新开始一轮讨论"。

### 5.6 `POST /api/jobs/{id}/conversation/{turnId}/revert`

```jsonc
{"ok": true, "job": { /* 已恢复的产物与 XML */ },
 "turn": {"id":"r...", "mode":"revert", "message":"回滚 r120209185324a2", "reverts":"r120209185324a2"}}
```

- 恢复的是该轮改前的产物快照，含 `guard` 与 XML。
- 原轮次被标记 `reverted: true`，重复回滚返回 409。
- 阶段级 `propagate: true` 的轮次，下游产物也一并恢复。

---

## 6. 错误码（前端可直接分流）

| 状态 | 场景 | 建议提示 |
|---|---|---|
| 400 | 任务 id 不合法 | 回到任务列表 |
| 404 | 任务不存在 / turnId 不存在 | 回到任务列表 |
| 409 | `perform` 还没跑就重试；重复回滚；已回滚的轮次 | "请先完成逐幕编排" / "这一轮已经撤销过了" |
| 422 | 空要求 / 超长要求 / 幕号或段号越界 / 指定步骤不是模型步骤 | 直接展示 `detail` |
| 502 | 模型未配置、超时、连续两次没返回合法 JSON | "AI 这次没给出可用结果，原剧本未改动，请重试" |
| 503 | 模型未就绪 | 检查服务模型配置 |

**失败时产物不变**：模型调用失败、形状不合格、快照写入失败都不会留下"半改"的状态。

---

## 7. 交互侧注意事项（踩过的坑）

1. **不要自己拼场景 XML**。改完产物后用 `/api/jobs/{id}/xml`；定向重试返回的 `job.xml` 已是最新。
2. **不要缓存 `ref` 跨流程重跑**。重跑 `plan` / `perform` 后幕序可能变；每次打开面板先拉 `units`。
3. **不要用 `/api/command` 做这件事**。那是老演示页的无状态微调接口（请求里要带整份 scenes），
   与 Job 里的修订层互不相通；连续对话和撤销只在 Job 上有。
4. **同一 Job 的修订是串行的**。后端有 per-job 锁，两个用户同时改同一幕会排队，不会互相吞掉；
   但 UI 上最好也禁用重复提交（一次修订要几秒）。
5. **`turn.changes` 是字段级差异**，适合做高亮；完整前后文本在快照里，不要在前端塞进 localStorage。
6. **`raw` 是模型原话**，可能含解释文字；展示时标为"模型原始返回"，不要直接当 JSON 解析。

---

## 8. 离线自测（不需要模型密钥）

```bash
# 后端服务用 XIYUE_MOCK_LLM=1 启动后，所有修订接口都返回形状正确的假结果
python tests/revision_check.py     # 34 项：定向重试只改一幕、多轮历史、回滚、错误边界
python tests/pipeline_check.py     # 23 项：六段流水线本身
python tests/http_check.py         # 含修订接口的路由与错误边界断言
```

假模型的行为是固定的：定向重试把目标幕的 `skill` 改成 `blink`，阶段级返回该步形状正确的内容。
它只验证链路，**不评估编排质量**。

---

## 9. 目前故意没做的（别当成 bug）

- **流式输出**：一次修订是一次 `chat` 调用，前端轮询或转圈即可。
- **跨进程并发锁**：锁是进程内的；单实例部署够用，多实例要换分布式锁。
- **审批流 / 发布态**：修订直接写产物，没有"草稿 → 待审 → 已发布"状态机。
- **精确到字形/文本对象的重试**：目前 scope 到「幕 / 段」；C 端真正挂特效靠 `textIds`，
  由守护段根据 `target` 原文片段算，不需要交互侧传 textId。
- **多用户会话隔离**：Job 就是会话单元，没有账号体系。

---

## 10. 下一步如果交互侧要加 UI

建议最小改动范围：在 `static/console.html` 的「逐幕编排」产物区，给每一幕加一个"重做"按钮，
点击后弹出输入框 → 调 `scenes/{scene}/retry`；在右侧栏加一个「对话记录」折叠区，
渲染 `conversation.turns` 并提供"撤销"按钮。这两处都不用动流水线或守护段。
