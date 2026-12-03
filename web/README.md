# 戏阅前端（web/）

Vue 3 + Vite 5 + TypeScript（strict）+ Pinia + Vue Router + Vitest。

这个工程替代了原来 `static/` 下几个几千行的单文件 HTML。目标不是"换个框架重写一遍"，
而是把已经调好的演出效果**装进一个可维护的结构**里：能构建、能类型检查、能单测、能按路由拆页。

## 命令

```bash
cd web
npm install          # 首次
npm run dev          # http://127.0.0.1:5199，/api 与 /static 反代到 8099
npm run build        # 同步资源 → vue-tsc 类型检查 → vite build 到 web/dist
npm run typecheck    # 只做类型检查
npm test             # vitest run
```

构建产物由 FastAPI 直接托管：`python run.py` 后访问 <http://127.0.0.1:8099/>。
`/`、`/stage`、`/console`、`/read` 都返回 `dist/index.html`，由前端路由分流；
`/api/*` 不受影响，未知接口仍返回 JSON 404。

## 页面

| 路由 | 页面 | 来源 | 说明 |
|---|---|---|---|
| `/` | **主界面：立体演出 + 编排台** | `static/stage.html` 机械抽取 + 右栏编排台 | 3D 纸页在中间演，编排台在右侧说话；编完原地重演，不用再点「3D 演出」。`?read=1` 直接进阅读器 |
| `/console` | 编排工作台 | 用 Vue 组件重写 | 步骤 / 产物 / 修订对话 |

`/` 就是全部：原来 `/`（2D 纸页编排）与 `/stage`（3D 演出）是两件事，
编完要再点一次才看得见效果。现在合成一个页面 —— 说一句、看它演。

`views/DeviceView.vue` + `device/engine.js` 的纸页宿主仍然留档（`/paper` 未挂路由）：
同一份 device 引擎是单例，两个宿主同时存在会串文档与剧本，所以纸上模式不再并行提供。
2D 阅读需求由舞台的阅读器（`?read=1`，F 键）承担。

## 分层

```
src/
  stage/                 立体演出内核（与框架无关）
    engine.js            OFD 几何排版 + 时间轴 + 特效（自 static/stage.html 机械抽取）
    stage.css            内核样式（同上）
    model/typeset.ts     纯文本 → 纸页几何（有测试）
    model/notes.ts       右栏批注的收录规则（纯函数，有测试）
    model/spot.ts        文段聚光的包围盒合并（纯函数，有测试）
  device/                沉浸式装置内核（与框架无关）
    engine.js            技能注册表 + 编排 + 播放 + 导出（自 static/index.html 机械抽取）
    device.css           装置样式（同上，挂载时注入、离开即移除）
  components/
    StageHost.vue        舞台宿主 DOM（只有结构，逻辑全在内核）
    console/*            工作台：文档入口 / 步骤 / 产物 / 修订
    ToastHost.vue
  views/                 DeviceView / StageView / ConsoleView
  stores/                doc（当前文档，唯一来源）/ session（任务与修订）/ ui（提示）
  api/                   http（超时+错误分流）/ endpoints / types
  lib/gongwen.ts         公文切段规则 + 默认示例（装置页与舞台共用）
  lib/doc.ts             纯文本 → 版式段落（工作台用，有测试）
```

### 两套内核为什么共存
`stage/` 是 OFD 毫米级坐标的 3D 纸页演出；`device/` 是段落级的"逐段特效 + 编排剧本"装置。

但它们**不再是两个 demo**：文档只有一个来源（`stores/doc.ts`）。

```
装置页载入正文 ──► parseGongwen 切段 ──► stores/doc（唯一文档）
                                            │
                          ┌─────────────────┴──────────────────┐
                          ▼                                    ▼
                  装置页逐段编排                      stage/model/typeset 排成纸页
                  （模型返回 scenes）                  （同一份段落、同一套类型）
                          │                                    │
                          └──── scenes 落到对应段落 ────────────┘
                                   舞台右上「编排 N 幕」，点一条跳到那一段
```

- `lib/gongwen.ts`：公文切段规则（原来只在内核里，现在两边共用）+ 默认示例正文
- `stage/model/typeset.ts`：纯文本 → 舞台能吃的纸页几何（`pages[].segs[]` + `pages[].lines[]`），
  带 `blocks[]` 记录每段落在哪些 seg 上
- `stores/doc.ts`：文档、段落、剧本、排版结果；落 localStorage，刷新后两个页面仍是同一份

**为什么不是让舞台去读 doc.json**：doc.json 是原公文的字符级几何，换一份正文就得重做 OFD。
现在舞台按文本现排。**doc.json 的兜底已经删掉** —— 它是另一份公文，
留着等于"什么都没编排也能演出一场"，与"没编排就不演"冲突。
舞台没有文档时进「空场」：台、光、尘埃照旧，纸是空的，不演任何内容。

**两处必须知道的坑**：
1. 内嵌的 `font_10_10.ttf` / `font_17_17.ttf` 是**原文档的子集字体**，渲染别的正文会缺字
   （缺字宽度为 0，整行被压成一条）。文本排版一律走系统字体栈（`sys-fs` / `sys-xbs` / `sys-ht`）。
2. 引擎里 `const capEl = $('#caption')` 这类**模块顶层**元素引用，在生产包里求值早于 Vue 挂载 DOM，
   会恒为 null，首次 paint 就抛错。已改成惰性获取（`capRefs()`）。

两个内核都用 `document.querySelector` 取节点，因此**同一时刻只能存在一个**：
`DeviceView` 不做 KeepAlive（离开即销毁 DOM 与样式），`StageView` 才被缓存。

### 为什么内核没改写
演出内核依赖 OFD 的毫米级坐标与逐字时间轴，重写的风险远大于收益。
工程化先做的是**边界**：

- 从全局脚本变成 ES 模块 —— 以前上千个符号挂在脚本作用域，现在只有少量导出；
- 资源路径统一走 `BASE_URL`，不再依赖"页面必须放在 static/ 下"；
- 启动由外壳控制（`startStage()` / `stopStage()`、`startDevice()` / `stopDevice()`），不再一加载就自动开演。

### 装置页的三个工程化处理
1. **样式按需注入**：`device.css` 含 `body` / `*` 等全局选择器，只在 `DeviceView` 挂载期间
   以 `<style data-device>` 注入，卸载即移除，避免污染 `/console`。
2. **全局监听幂等**：原脚本在 `bind()` 里绑 `keydown` / `resize`。Vue 会重复挂载，
   直接搬会叠加（空格键播放两次）。抽取时改用 `AbortController`：每次 `bind()` 先撤上一轮。
3. **主题只有一处来源**：`device.css` 不再自己写 `:root` 色值，颜色全部来自 `styles/tokens.css`
   （日间 `:root` / 夜间 `html[data-theme='dark']`）。默认是亮色的「宣纸书房」，
   顶栏「⋯ → ☾」切夜间，选择存 `localStorage`，`index.html` 里有一段先于样式执行的脚本防白闪。
   3D 演出页不跟随主题：`stage.css` 自带暗场，那是放映厅。

### 编排台搬进剧场后，两个宿主怎么分开
`device/engine.js` 现在有两种宿主：纸页（有 `#doc`）与剧场右栏（没有）。
所有纸面专属的查询走 `P(sel)`：不在纸页宿主时返回一个游离节点，赋值与 `classList` 都落空 ——
不必给几十处调用逐个加 `null` 判断。事件绑定也拆成 `bindPanel()` / `bindPaper()`：
剧场里若照旧绑 `#btnPlay` / `#caption`，命中的是舞台自己的播放键与字幕条（同名不同物）。

播放出口 `playAll(startIdx)` 同理：纸页自己演，剧场派发 `xiyue:stage-play`，由外壳转给舞台。
这样面板不必把 2700 行的演出内核拖进来。

### 「没编排就不演」的三条边界
产品上定死的是：**有正文 ≠ 排过了**。

| 场景 | 行为 |
|---|---|
| 首次进入 | 有示例正文（`stores/doc.restore()` 回落），纸摆上台但静止；字幕/幕号/进度条全部收起，底部一条状态条提示去点「开始编排」 |
| 点「开始编排」 | 舞台先清场（`xiyue:stage-reset` → `T=0` 停演），编排在后台跑；新剧本到了才从第一幕演 |
| 刷新 | `scenes` 还在 localStorage 里 → 直接演上次那场，不再请求模型 |

实现上对应四处：
- `stage/engine.js` 的 `bootDoc()`：`setPlaying(__scenes.length > 0)` —— 没有剧本就不起幕。
- `stage/engine.js` 的 `setStageScenes()`：空剧本同样不播；重建时间轴后归零。
- `StageView.vue` 的 `sceneRev` 监听：`scenes.length` 为 0 时**不** `playScene(0)`
  （面板挂载时会写回一次空剧本，那是「接回来」不是「排好了」）。
- `stage/engine.js` 的 `#fade` 开场黑幕：只在 `S.playing` 时挂 —— 时间停在 0 时它原本恒为 1，
  全屏黑幕会把整块舞台盖死，纸画得再好也看不见。

### 为什么阅读器不做成独立路由
阅读器需要复用内核排版出的纸页 DOM。若 `/read` 再渲染一份 `<StageHost>`，
页面里会有两套 `#stage` / `#reader`，而内核用 `document.querySelector` 取节点，
必然命中缓存里那份隐藏的 DOM，表现为"点阅读没反应"。
所以阅读用 `/?read=1` 表达，页面始终只有一份宿主。

### 状态只有一份
任务现场、可修订单元、对话时间线都在 `stores/session.ts`。
视图只表达意图，不自己 `fetch`，避免"提交后一边刷新一边用旧 job 渲染"的竞态。
后端写操作后统一按「刷新任务 → 刷新修订数据」的顺序推进。

## 测试覆盖什么

只测容易错、且错了不容易被肉眼发现的纯逻辑：

- `gongwen.ts`：`normalizeDocText` 只吃「汉字↔数字/字母/%」之间的半角空白（`2026 年 9 月 30 日` → `2026年9月30日`、
  `〔2026〕27 号` → `〔2026〕27号`），不动纯西文词间空格，**也不跨行**（空白类用 `[ \t\u00a0]` 而非 `\s`，
  否则整篇传进来会把「落款\n日期」并成一行）；`parseGongwen` 切段在归一时段数与类型不漂移。
- `typeset.ts`：折行不让标点落行首、西文按半宽估算、seg 带真实段落类型（`k`）、
  归一后的日期不被拆行；`breakTitle` 超长标题断成两行且落在「排查 / 专项」之间、不劈「安全隐患」、
  不留「的通知」孤尾、每行不超版心。
- `notes.ts`：带单位才算关键点、发文字号/页码/日期不收、同页去重、朱批置顶、单页上限。
- `spot.ts`：跨行 seg 合并成一个包围盒、零尺寸 seg 不参与、空输入返回 null。
- `doc.ts`：首行标题、次行主送、中文序号分节、末尾落款与日期。

## 这一轮修掉的四件事

### 1. 样式按需注入（首页被舞台 CSS 污染）
`stage.css` 里有 `#stage{position:fixed}`、`.brand{flex-direction:column}`、`header button` 这类裸选择器。
原先由 `engine.js` 顶部 `import './stage.css'` 引入，Vite 把它当成入口依赖 `modulepreload` 进 `index.html`，
于是**没进舞台页也吃到了舞台的样式**：品牌名被顶成竖排、纸张贴到左上角。

- `engine.js` 去掉 CSS 导入，`StageHost.vue` 挂载时插入 `<style data-stage>`、卸载时移除
  （与 `DeviceView` 注入 `device.css` 同一套规矩）。
- 装置页的舞台容器从 `#stage` 改名 `#dstage`，不再与舞台内核撞 id。

### 2. 中文断行（数字被拆行、标题被拆词）
- `normalizeDocText()` 在切段时逐行归一，删掉汉字与数字/字母/% 之间的排版空格 ——
  这类空格正是「2026 年 9 月」/「30 日」被折断的原因；正文再加
  `line-break:strict; word-break:normal; overflow-wrap:break-word; text-wrap:pretty`。
- 标题两条路都收：装置页 `fitTitle()` 把字号从 23px 收到 15px 保证一行；舞台
  `breakTitle()` 按 `WORD_HEADS`（关于/开展/专项/安全隐患…）在版心允许位置往前找语义断点，两行均分。
- 段落类型不再靠「字号大就当红头」猜：`typeset` 在 seg 上写 `k`，引擎 `buildBlocks()` 优先读它。
  （此前标题被误判成红头，于是整行变红。）

### 3. 3D 演出真的立体
- 静止阅读不再完全正对相机：保留 `rot -5.2°` / `tilt 3.2°`，相邻页按 `d*12px` 横向错开、
  `-34px` 退后、`-2.4°` 偏航，`--dim:0.26`；`cl` 连续插值，姿态不硬切。
- 纸边做两层断面：`.pg::before` + `.pg::after`（错开 2.5/3.5px、`translateZ(-12px)`），静止也有三四张厚度。
- 可读性基线重定：`GHOST 0.04 → 0.62`（当前页未读字像铅笔底稿）、`GHOST_OFF 0.26`、
  `OP_FLOOR 0.3`（写字动画不许整帧消失）—— 此前邻页压暗 + 未读字近乎全透明，观感像"一块黑板"。

### 4. AI 编排落到纸面（此前 AI 与展示是两套东西）
- `SCENE_FX` 给 16 个技能各配一条可截帧识别的曲线（reveal / slide / rotate3d / blink / glow /
  typewriter / scan / marker / countup / decode / stamp / wave / glitch / shake / spotlight / chroma）。
- `applyScenes()` 把剧本的 `sc.p` → 段落 → `indexOf(sc.target)` 命中真实字符，
  改写这些字的 `fx/t0/dur`，并 push `{type:'scene'}` 节拍；**`indexOf < 0` 整幕跳过**，不做模糊兜底。
- 字幕栏新增「AI 编排」分支：`第 3 幕 · scan · 1.5s` + 模型给的理由，进度条转朱红。
- 装置页纸面上多两样东西：命中句加 `.ai-anchor`（1px 红下划线，不盖字），段右页边挂 `.scm` 圆形幕号
  （点击 = 演这一幕，hover = 字幕 + 划线加深）。

## 只有纸，没有左栏

- **左栏已整栏删除**（不是折叠）。载入文档、阅读角色、渲染能力三张卡对着一份正在读的公文没有一处用得上；
  正文由应用侧给出，阅读界面不再要求人先粘贴文本。换文档走顶栏「工作台」（`/console` 的 `DocLauncher`）。
  `.app` 只剩 `top / main` 两行，`.panel-open` 时才出现右栏 392px。
- **只有一张嘴**：页面底部原本还有一条 `.commandbar`（常用指令 + 输入框 + 编排），与右栏编排台
  是同一套逻辑。已删除，唯一输入框在右栏底部，常用指令是它左边的 `✦`。
- **渲染能力进「资料」**：`#capSwitch` 从左边栏挪到右栏 `资料 → 渲染能力` 折叠，能力协商逻辑零改动；
  「资料」四个折叠默认全收，打开是一列标题而不是一屏技能卡。
- **字幕不再压纸**：`.caption` 从 `position:absolute` 浮层改成 `main` 里控制条上方的一行，
  `.caption{display:none}` / `.caption.show{display:flex}`；之前那个 `bottom:104px` 是给已删除的
  commandbar 留的，删条之后它正好盖住正在演的那一句。
- **七个「智能体」是假的，已删除**：原来 `AGENTS` 是写死数组，`setAgent()` 靠 `await sleep(180)` 逐条点亮，
  后台实际只有一次 `/api/analyze`。现在换成三行真实进度：本地切段（真实段数/字数）、
  模型编排（真实请求耗时）、剧本落纸校验（`blockText(s.p).indexOf(target)`，与舞台 `applyScenes` 同一口径，
  部分命中给 `warn` 而不是绿灯）。
- **播放器按需出现**：`updateSums()` 切 `body.has-script`，没有剧本时不显示 `.controlbar`。
- **字数一个口径**：`docLen(bs)` 同时供顶栏、编排步骤、对话使用（此前顶栏与步骤一个 820 一个 832）。
- **顶栏**：3 个主入口 + `⋯`（配音 / 氛围音 / 剧场模式 / 提示词管理）。

## 右栏 = 编排台（对话驱动）

右栏不再是一列面板，而是三个视图：**编排台（对话）/ 剧本 / 资料**。

- **对话是主视图**：`你` 右对齐气泡 → `戏阅` 左侧竖线回复，回复里带三行真实步骤（原地更新，不新开消息）、
  产物卡片（`14 幕 · 30.8s · 9 种技能 · 14/14 可落纸`，点进剧本）与操作按钮（从头演一遍）。
  编排过程不再放左栏小卡：点「开始编排」自动展开右栏并切到编排台。
- **编排完成把纸面带到第一幕**：结果必须落在纸上，幕号 / 锚点句与剧本同一份数据。
- **剧本一行一幕**：序号 / 技能 / 标签 / 时长 / 命中句；点行**就地展开**完整段落（命中句高亮）、
  为什么这么编、效果下拉、强度/时长滑杆、试演/上移/下移/删除。旧的「列表 + 底部编辑器」已删除。
- **hover 联动**：指向某一行，纸面对应段落亮一下（`.fx-para.peek`）。
- **点纸面段落直接落到那一幕**：有幕就展开该行，没幕就在对话里提示补一幕（不再绕道技能库）。
- 数据层两个细节：`state.chat` 只在换文档时重建（同一份正文重排不清记录，靠 `state.docRaw` 判重）；
  `state.unread` 给你停在剧本 tab 时留一个未读点。

## 迁移状态

- 两个内核仍是 `engine.js`（JS），已被类型检查排除（`allowJs` + `checkJs: false`）。
  下一步按 `model/` 的方式逐块 TS 化，优先顺序：时间轴 → 特效分派 → 版面测量。
- 旧 `static/*.html` 保留，可随时回滚对照；后端在 dist 不存在时会自动回落到它们。
- `static/` 的 `doc.json`、`fonts/`、`image_*.png` 由 `tools/sync-assets.mjs` 在 build 前同步到 `public/`，
  不要手工改 `web/public` 里的副本。
- 抽取脚本（改旧页后重跑即可，不要手改产物）：
  - `tools/extract-stage.mjs` → `static/stage.html` → `src/stage/*`
  - `tools/extract-device.mjs` → `static/index.html` → `src/device/*` + `views/DeviceView.vue`
- 已验证的回归脚本：`_web.mjs`（演出 + 阅读 + 工作台）、`_dev.mjs`（装置页 + 路由互斥）、
  `_chat.mjs`（编排台：对话流 / 剧本行内调参 / hover 联动 / 窄屏浮层，会消耗一次 token）、
  `_orch.mjs`（真实模型编排一次，会消耗 token，按需运行）。
