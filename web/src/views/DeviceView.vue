<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import deviceCss from '@/device/device.css?inline'
import { useDocStore, type Scene } from '@/stores/doc'
import { currentTheme, toggleTheme, type Theme } from '@/lib/theme'
import { shortcutBlocked } from '@/lib/keys'
import type { GongwenBlock } from '@/lib/gongwen'

/**
 * 沉浸式阅读装置（原 static/index.html）。
 *
 * 三块都是从旧页机械抽取，视觉与交互未改：
 *   device.css  → 原 <style>
 *   device/engine.js → 原 <script>（去掉 IIFE 与自动 init）
 *   本模板      → 原 <body> 结构
 *
 * 三个工程化处理：
 * 1. 样式含 body / * 等全局选择器，只在挂载期间注入，离开即移除，避免污染其它路由；
 * 2. 引擎用 document.querySelector 找 DOM，所以本页不做 KeepAlive 缓存，
 *    与 /stage 的 3D 引擎互斥存在，不会出现两份 #stage；
 * 3. 这一页是「文档的入口」：载入正文、跑完编排后，把同一份段落与剧本交给 store，
 *    舞台据此排版。之前两边各读各的文档，看起来就是两个无关的 demo 拼在一起。
 */
defineOptions({ name: 'DeviceView' })

interface DeviceEngine {
  startDevice(): void
  stopDevice(): void
  watchDeviceDoc(cb: (blocks: GongwenBlock[], name: string) => void): void
  watchDeviceScenes(cb: (scenes: Scene[]) => void): void
}

let engine: DeviceEngine | null = null
let styleEl: HTMLStyleElement | null = null
const docStore = useDocStore()

/**
 * 阅读优先：默认只有一张纸，编排台按需从右侧展开。
 * 没有左栏 —— 载入文档、阅读角色、能力开关都不该占阅读画面：
 * 换文档在「工作台」，能力开关在右栏「资料」，说话只有编排台底部那一个输入框。
 */
const panelOpen = ref(false)
const moreEl = ref<HTMLDetailsElement | null>(null)
const quickEl = ref<HTMLDetailsElement | null>(null)
const theme = ref<Theme>(currentTheme())
const flipTheme = () => { theme.value = toggleTheme() }
const togglePanel = () => { panelOpen.value = !panelOpen.value }
const closeMore = () => { moreEl.value?.removeAttribute('open') }
const closeQuick = () => { quickEl.value?.removeAttribute('open') }
const onKey = (e: KeyboardEvent) => {
  if (e.key !== 'Escape') return
  /* 在输入框里按 Esc 是取消这次输入，不该顺手把右栏收掉 */
  if (shortcutBlocked(e.target)) return
  panelOpen.value = false
  closeMore()
  closeQuick()
}
/* 引擎没有 Vue 的引用：它要展开右栏时发一个事件，这里接住。
   编排过程必须在右栏可见，不能因为右栏收起就变成"后台静默跑"。 */
const onPanelReq = () => { panelOpen.value = true }

onMounted(async () => {
  styleEl = document.createElement('style')
  styleEl.dataset.device = '1'
  styleEl.textContent = deviceCss
  document.head.appendChild(styleEl)
  window.addEventListener('keydown', onKey)
  window.addEventListener('xiyue:panel', onPanelReq)

  engine = (await import('@/device/engine.js')) as unknown as DeviceEngine
  // 先注册再启动：init() 会立刻载入示例正文，回调要能收到第一份文档
  engine.watchDeviceDoc((blocks, name) => docStore.adopt(blocks, name))
  engine.watchDeviceScenes((list) => docStore.setScenes(list))
  engine.startDevice()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('xiyue:panel', onPanelReq)
  engine?.stopDevice()
  styleEl?.remove()
  styleEl = null
})
</script>

<template>
  <div class="device-root">
<div class="app" :class="{ 'panel-open': panelOpen }">
  <!-- ================= 顶栏 ================= -->
  <header class="topbar">
    <!-- 阅读时画面上只该有纸；编排台按需从右侧展开 -->
    <div class="toggles">
      <button class="tbtn" :class="{ on: panelOpen }" id="btnPanel" title="编排台、剧本与导出" @click="togglePanel"><span class="ic">▤</span>编排台</button>
    </div>
    <div class="brand">
      <span class="logo">阅</span>
      <div><b>OFD 阅读器</b><i>公文沉浸式阅读</i></div>
    </div>
    <div class="top-doc">
      <span class="dot"></span>
      <b id="docTitle">未载入文档</b>
      <span class="sep">·</span><span id="docStat">0 段 · 0 字</span>
      <span class="sep">·</span><span id="topMode">表演模式</span>
    </div>
    <div class="top-actions">
      <RouterLink to="/stage" class="tbtn" style="text-decoration:none"><span class="ic">▣</span>3D 演出</RouterLink>
      <RouterLink to="/console" class="tbtn" style="text-decoration:none"><span class="ic">▤</span>工作台</RouterLink>
      <button class="tbtn accent" id="btnModel"><span class="ic">⚙</span>AI 服务</button>
      <details class="more" ref="moreEl">
        <summary title="更多">⋯</summary>
        <div class="more-menu" @click="closeMore">
          <button class="tbtn" id="btnTheme" @click="flipTheme"><span class="ic">{{ theme === 'dark' ? '☀' : '☾' }}</span>{{ theme === 'dark' ? '日间' : '夜间' }}</button>
          <button class="tbtn" id="btnVoice"><span class="ic">♪</span>配音</button>
          <button class="tbtn" id="btnAmbient"><span class="ic">◍</span>氛围音</button>
          <button class="tbtn" id="btnTheater"><span class="ic">◱</span>剧场模式</button>
          <a class="tbtn" href="/admin" style="text-decoration:none"><span class="ic">✎</span>提示词管理</a>
        </div>
      </details>
    </div>
  </header>

  <!-- ================= 舞台 ================= -->
  <main class="main">
    <div class="stage-wrap" id="stageWrap">
      <div class="stage" id="dstage">
        <div class="paper">
          <article class="doc" id="doc"></article>
          <!-- AI 编排落到纸面上的两样东西：页边幕号 + 段落里的锚点句。
               它们由引擎按剧本生成，不是装饰 —— 换一份剧本，标记跟着换。 -->
          <div class="pmarks" id="pmarks"></div>
        </div>
      </div>
    </div>

    <div class="caption" id="caption">
      <span class="cap-tag" id="capTag">关键数据</span>
      <p id="capText"></p>
    </div>

    <div class="controlbar">
      <button class="play" id="btnPlay">▶</button>
      <div class="timeline" id="timeline">
        <div class="track"></div>
        <div class="fill" id="tlFill"></div>
        <div class="marks" id="tlMarks"></div>
      </div>
      <span class="time" id="timeTxt">00:00 / 00:00</span>
      <div class="speed" id="speedBox">
        <button data-speed="0.75">0.75×</button>
        <button data-speed="1" class="on">1×</button>
        <button data-speed="1.5">1.5×</button>
      </div>
    </div>
  </main>

  <!-- ================= 右栏 = 编排台 =================
       编排不是"一堆面板"，是一段对话：
       你说一句 → 阅读器回一句 + 真实步骤 → 产物以卡片附在回复里。
       剧本序列是对话的另一种视图（按段落排），不是另一套逻辑。 -->
  <aside class="panel">
    <div class="panes">
      <button data-pane="chat" class="on">编排台<em id="chatDot" hidden></em></button>
      <button data-pane="script">剧本<b id="paneCount">0</b></button>
      <button data-pane="more">资料</button>
    </div>

    <!-- 编排台：对话流 + 底部输入。整页只此一个输入框，不做"纸下面再来一条" -->
    <section class="pane" id="pane-chat">
      <div class="chat" id="chatList"></div>
      <div class="chat-bar">
        <details class="quick-drop" ref="quickEl">
          <summary title="常用指令">✦</summary>
          <div class="quick-pop" @click="closeQuick">
            <div class="quick" id="quickChips">
              <button data-cmd="更炫一点">更炫一点</button>
              <button data-cmd="克制一些">克制一些</button>
              <button data-cmd="重新编排">重新编排</button>
              <button data-cmd="给关键数据加数字滚动">数字滚动</button>
              <button data-cmd="把风险和追责部分做成警报">风险警报</button>
              <button data-cmd="导出剧本">导出剧本</button>
            </div>
          </div>
        </details>
        <input id="chatInput" placeholder="说一句：把时限做成警报 / 第三段换成数字滚动" />
        <button id="chatSend" title="发送（Enter）">↑</button>
      </div>
    </section>

    <!-- 剧本：一行一幕，点开就地调参；点行同时让纸面滚到那一段 -->
    <section class="pane" id="pane-script" hidden>
      <div class="script-head">
        <div class="sum"><b id="sumScenes">0</b><span>幕</span></div>
        <div class="sum"><b id="sumDur">0s</b><span>时长</span></div>
        <div class="sum"><b id="sumSkills">0</b><span>技能</span></div>
        <button class="ghost" id="btnReplay">从头演</button>
      </div>
      <details class="analysis-box" id="analysisBox" hidden>
        <summary><span class="arrow">▶</span>模型读懂了什么</summary>
        <div class="ab-body" id="analysisBody"></div>
      </details>
      <div id="sceneList" class="scenes"></div>
    </section>

    <!-- 资料：技能库与导出，实施/交付时才用，默认全折叠 —— 打开就是一列标题，不铺满屏 -->
    <section class="pane" id="pane-more" hidden>
      <details class="fold">
        <summary>技能库 · 16 个效果<span>点卡片套用到选中段落</span></summary>
        <div class="skill-grid" id="skillGrid"></div>
        <div class="sec-h" style="margin-top:14px"><span>SKILL 描述文件</span><span class="line"></span></div>
        <pre class="code" id="skillJson"></pre>
      </details>

      <details class="fold">
        <summary>渲染能力<span class="cap-badge" id="capState">全能力</span><span>实施方开关，下一次编排生效</span></summary>
        <div class="caps" id="capSwitch"></div>
        <p class="hint" id="capHint">点选后下一次编排生效。</p>
      </details>

      <details class="fold">
        <summary>场景 XML · 与专利字段对齐<span>导出交付物</span></summary>
        <pre class="code xmlbox" id="xmlPreview"></pre>
        <div class="exp-actions">
          <button class="pri" id="btnExport">下载表演场景 XML</button>
          <button id="btnCopy">复制剧本 JSON</button>
          <button id="btnShare">生成分享链接（模拟）</button>
        </div>
      </details>

      <details class="fold">
        <summary>模块映射<span>评审用</span></summary>
        <table class="mini-table">
          <tr><th>专利模块</th><th>本 Demo 实现</th></tr>
          <tr><td>文书分类</td><td>标题/文种识别，输出「行政通知」</td></tr>
          <tr><td>要素标签</td><td>正则+结构特征抽 7 类要素（数据/时限/主体/风险/任务/目标/结论）</td></tr>
          <tr><td>标签表演</td><td>标签 → Skill 的匹配规则 + 强度档位</td></tr>
          <tr><td>剧情编排</td><td>生成有序剧本：段落定位 / 效果 / 参数 / 时长</td></tr>
          <tr><td>场景 XML</td><td>page / paragraph / text / effect / params</td></tr>
          <tr><td>动态加载</td><td>按剧本时序触发 + 进度轴跳转</td></tr>
          <tr><td>交互调整</td><td>选中段落换 Skill、滑杆调参、自然语言微调</td></tr>
        </table>
        <p class="hint">本方案为产品设计参考，具体实施请结合公司合规与法务要求确认。</p>
      </details>
    </section>
  </aside>
</div>


<canvas class="fx-canvas" id="fxCanvas"></canvas>
<div class="toast" id="toast"></div>
</div>
</template>
