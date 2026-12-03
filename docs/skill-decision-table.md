# 技能决策表 v1

**定位**：只服务「文件炫酷预览」，不涉及任何内容修改（不改字、不加字、不解释）。

这张表是三方共同依据，改一行就三方同步：

| 使用方 | 用途 |
|---|---|
| 后端 AI / 规则导演 | 在候选集里选技能、判禁忌、控制节奏 |
| HTML 验证器（`static/index.html`） | 验证观感，只作参考实现 |
| C 端 OFD 阅读器 | 判断自己能不能画、画不了退到哪 |

源码唯一来源：`app/skills/registry.py` 的 `RENDER_SPEC`（导入时自检，配错直接抛错）。

---

## 一、原语词表（客户端必须实现的最小集合）

一个技能 = 若干原语的组合。**客户端只需实现这 11 个原语 + 一条缓动曲线求值，就能吃下全部 16 个技能**，不必为每个技能 id 各写一份渲染代码。

新增原语等于新增跨端工作量，必须两端确认后才能加。

| 原语 | 含义 | 客户端需要具备 | OFD 里的实现要点 |
|---|---|---|---|
| `opacity` | 透明度渐变（含闪烁往返） | 局部区域带 alpha 重绘 | 重绘该文本块，按曲线调制前景 alpha |
| `translate` | 位移（X/Y） | 绘制时叠加偏移矩阵 | 文本块绘制前乘平移矩阵，需向外扩裁剪框防截断 |
| `scale` | 等比/单轴缩放 | 叠加缩放矩阵 | 同上；`scaleX=cos θ` 用于近似 3D 翻转 |
| `rotate` | 平面旋转 | 叠加旋转矩阵 | 以字形框中心为原点，注意基线补偿 |
| `clip` | 区域裁剪/遮罩生长 | 可设裁剪矩形并逐帧变化 | 用 clip 区域限制重绘范围（也是性能关键） |
| `color` | 墨色/描边着色 | 可替换绘制颜色或叠色 | 不改原色时可叠半透明色层，保留文字可读性 |
| `pageDim` | 压暗其余区域 | 整页叠层 + 局部提亮 | 整页叠暗色层，目标区域用反向裁剪挖洞 |
| `layerBlend` | 图层通道偏移 | 至少两个可偏移的合成层 | RGB 分离需三次绘制，成本高，见能力协商 |
| `glyphStagger` | 逐字错峰 | **能枚举字符框**（每个字的 bbox） | 从 OFD 文本对象取字形定位；拿不到就不能接这类幕 |
| `textInterp` | 文本内容插值 | 能对一段文字**重排版** | 数字滚动会改变字宽 → 需定宽数字或右对齐基线，否则整行抖动 |
| `particle` | 粒子发射 | 有独立合成层，不触发整页重绘 | 无合成层时应退化，不要用整页重绘做粒子 |

---

## 二、渲染规格（16 个技能）

| id | 名称 | 族 | 作用域 | 原语 | 成本 | 依赖 | 退化到 |
|---|---|---|---|---|---|---|---|
| `reveal` | 标题揭示 | 入场 | 段落 | opacity, translate, clip | low | — | slide |
| `slide` | 上浮入场 | 入场 | 段落 | opacity, translate | low | — | **slide（终点）** |
| `rotate3d` | 立体旋转 | 强调 | 逐字 | rotate, scale, opacity, glyphStagger | mid | glyphBoxes | glow |
| `blink` | 警示闪烁 | 警示 | 段落 | opacity | low | — | glow |
| `glow` | 荧光呼吸 | 强调 | 段落 | color, opacity | low | — | slide |
| `typewriter` | 逐字打印 | 入场 | 逐字 | textInterp, opacity | mid | glyphBoxes, textInterp | reveal |
| `scan` | 光束扫描 | 强调 | 段落 | clip, translate | low | clipRegion | marker |
| `marker` | 荧光划线 | 强调 | 段落 | clip, color | low | clipRegion | glow |
| `countup` | 数字滚动 | 数据 | 数字 | textInterp | mid | textInterp | glow |
| `decode` | 乱码解译 | 解密 | 逐字 | textInterp, glyphStagger | **high** | glyphBoxes, textInterp | glitch |
| `stamp` | 印章落定 | 收束 | 段落 | particle, opacity, rotate, scale | **high** | particleLayer | reveal |
| `wave` | 波浪起伏 | 强调 | 逐字 | translate, glyphStagger | mid | glyphBoxes | glow |
| `glitch` | 故障闪断 | 警示 | 段落 | clip, layerBlend | mid | clipRegion, layerBlend | shake |
| `shake` | 震动告警 | 警示 | 段落 | translate, color | low | — | glow |
| `spotlight` | 聚光聚焦 | 聚焦 | 段落 | pageDim, opacity | low | pageDim | glow |
| `chroma` | 色散重影 | 强调 | 段落 | layerBlend | **high** | layerBlend, fullRepaint | glitch |

退化链一律收敛到 `slide`（唯一自洽终点），最长 5 跳：

```
chroma → glitch → shake → glow → slide
decode → glitch → shake → glow → slide
scan   → marker → glow → slide
```

---

## 三、决策信号与禁忌

「适合」是加分的依据，「禁忌」是必须避开的用法 —— 两者都给模型，比只给描述准得多。

| id | 适合信号 | 禁忌 |
|---|---|---|
| `reveal` | 标题、开场、结论 | 不承担立题作用的普通段落不要用，会抢标题的位置 |
| `slide` | 背景、正文、过渡 | 退化终点，连着两幕都用会显得整场没有重点 |
| `rotate3d` | 责任主体、专名、机构 | target 超过 12 字不要逐字（会拖到十几秒）；不要用在数据句上 |
| `blink` | 时间节点、红线、禁止 | 全片不超过 2 次；不要与 shake/glitch 相邻，三连警示会麻木 |
| `glow` | 目标、指标、成效 | 不要用在与数据或指标无关的纯陈述句上 |
| `typewriter` | 主送机关、引语、抬头 | 只用于短行；长段落打字机会严重拖慢节奏 |
| `scan` | 条件、数据、范围 | 不要用于警示句，光带是中性引导，会削弱警示力度 |
| `marker` | 任务、要求、名词 | target 要落在名词性短语上；整句划线会变成高亮噪声 |
| `countup` | 关键数据、指标、数量 | 文号、年号、条款号这类非指标数字绝不能滚；单位要和数字一起滚 |
| `decode` | 风险、依据、隐秘 | 高成本全片最多 1 次；不要用在正式结论句上，会显得不可信 |
| `stamp` | 落款、签发、结论 | 只作末幕，全片一次；不要与其他收束效果并用 |
| `wave` | 口号、要求、节奏 | 只用于口号方针类短句；严肃追责段禁用，会显得轻佻 |
| `glitch` | 风险、隐患、异常 | 不要连续两幕；非风险内容不要用，会让人误以为文件出错 |
| `shake` | 追责、处罚、严禁 | 全片最多 1 次，留给最强追责；不要与 blink/glitch 相邻 |
| `spotlight` | 重点、结论、决策 | 只用于结论/目标段；不要插在并列条款中间，压暗其余会打断并列关系 |
| `chroma` | 数据、对比、反差 | 能力协商时优先被裁掉；仅用于同比/环比反差 |

---

## 四、节奏约束（族级，优先级高于单幕打分）

单幕打分只解决「这一幕用哪个」，不解决「连着几幕好不好看」。后者靠族级约束：

| 约束 | 规则 | 为什么 |
|---|---|---|
| 同族不连排 | 相邻两幕不得同属一族（入场/强调/警示/数据/解密/收束/聚焦） | 连排同族 = 视觉重复 |
| 警示配额 | 警示族全片 ≤ 3 次，`shake` ≤ 1 次 | 三连警示之后观众会脱敏 |
| 首末固定 | 首幕 `reveal`，末幕 `stamp`（缺能力则 `reveal`） | 起势与定案是骨架刚性要求 |
| 高成本配额 | `chroma` + `decode` + `stamp` 合计 ≤ 2 | 三个高速重绘项叠加会掉帧 |
| 逐字不连排 | 含 `glyphStagger` 的幕不相邻 | 连续两段逐字会像卡顿 |
| 原语去重 | 相邻两幕的原语集合不得完全相同 | 不同技能、同样动作，观感仍重复 |

---

## 五、能力协商：先裁能力，再排节奏

客户端在请求里声明能力，服务端**生成时裁剪**（不是运行时丢弃 —— 运行时丢弃会让节奏断裂）。

**已落地于 `app/skills/capabilities.py`**：`negotiate()` 产出可用技能集与降级映射；
模型工具 enum / 提示词目录 / 规则候选集在编排**之前**就收敛到可演技能；
`guard_scenes()` 最后兜底，漏网的幕按退化链换掉并记 `capability-degrade`。
裁剪后 `_fit_duration()` 会重排时长。契约 1.2 的 `textIds` 与 `profile` 也在同一条链上产出。

裁剪顺序（从贵到便宜）：

| 步骤 | 客户端缺失 | 处理 |
|---|---|---|
| 1 | `fullRepaint` | 裁掉 `chroma`，`decode` 降到 `glitch` |
| 2 | `particleLayer` | `stamp` → `reveal`（末幕仍是收束，只是没有粒子扩散） |
| 3 | `glyphBoxes` | `rotate3d`/`wave` → `glow`，`typewriter` → `reveal`，`decode` → `glitch` |
| 4 | `clipRegion` | `scan` → `marker` → `glow` |
| 5 | `pageDim` | `spotlight` → `glow` |
| 6 | 帧率不足（`minFrameMs > 33`） | 先裁高成本，再把 `intensity` 压到 ≤1.0 |
| 7 | 仍然不足 | 全场退到四件套：`reveal` / `glow` / `slide` / `blink` |

**裁剪后必须重排时长**：幕变短会留下空洞，要把省下的时间按优先级分给保留的幕，而不是让演出提前结束。

---

## 六、打分公式（基线与增强共用）

`app/pipeline/rules.py` 的实现，系数含义：

```
score = 2.0 × 命中 cue 数
      + 5.0 × |技能标签 ∩ 段落标签|
      + 4.0 × 段落标签命中技能加成表
      + 角色权重 / 6
      + 3.0 若需要 target 且抽得到
      - 8.0 若需要 target 却抽不到
      - 3.0 若段落过短（< 8 字）而技能是段落级
```

关键：**抽不到 target 的惩罚必须远大于加成**（-8 vs +3），否则模型会挑一个没有落点的技能，最后只能退化成整段动效。

---

## 七、C 端能力核查结论（已按 trueofdEdit_Qt5 源码核实）

| 原「待确认」项 | 结论 | 依据 | 对技能的影响 |
|---|---|---|---|
| 能否枚举字符框（glyphBoxes） | 逐字**位置**已有；真实 bbox 需封装 `cachePath[i].boundingRect()` | `textinfo.cpp:552-603,1319-1322` | 保守声明 false → `rotate3d`/`wave`/`typewriter`/`decode` 被裁 |
| 文本插值是否允许重排版（textInterp） | 可以，但重排是「全角=字号、半角=字号/2」启发式，不是真 advance | `CTextInfo::SetNewText`, `textinfo.cpp:1512-1560` | `countup` 可演；`decode`/`typewriter` 因 glyphBoxes 仍被裁 |
| 是否有独立合成层（particleLayer） | 无现成层，但有 `QGraphicsTextItem` 叠层先例，新增 Item 即可 | `pageitemview.cpp:484-500` | `stamp` 退到 `reveal` |
| 整页重绘代价（fullRepaint） | 高：全项目无 `update(rect)`，改一字重画整页 | `OfdPage.cpp:867-1136` | `chroma` 退到 `shake`，`glitch` 退到 `shake` |

把这份结论作为 `capabilities` 传给 `/api/analyze`，可演技能为 8 个：
`reveal / slide / blink / glow / scan / marker / countup / shake`。
若 C 端补齐 glyphBoxes bbox 与独立叠层，重新打开对应布尔量即可拿回被裁的技能，契约不用改。

额外提醒：C 端特效总入口 `ChildViewer::OnAnimation` 在 `iFlag=0` 时会把动画写回 OFD 文件
（`ChildViewer.cpp:1290-1315`）。**只读预览必须传 `iFlag=1`**，场景 XML 走包外文件，不写进 `trueAnimation` 附件。
