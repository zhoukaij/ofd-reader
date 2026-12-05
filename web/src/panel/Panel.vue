<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ArtifactsPane from './ArtifactsPane.vue'
import panelCss from './panel.css?inline'
import { useDocStore, type Scene } from '@/stores/doc'
import type { GongwenBlock } from '@/lib/gongwen'

/**
 * 编排台（右侧浮层）—— 3D 剧场里唯一的"说话的地方"。
 *
 * 结构与装置页的右栏同源，但宿主不同：这里没有纸。
 * 引擎（device/engine.js）用 inPaper() 判断宿主，paper 专属的查询全部落空，
 * 只跑「对话 → 编排 → 剧本」这一条链；演出交给 3D 舞台。
 *
 * 面板不缓存：离开剧场时必须真正停掉引擎侧的监听与定时器。
 */
interface PanelEngine {
  startPanel(seed: unknown): void
  setPanelDoc(seed: unknown): void
  stopPanel(): void
  watchDeviceDoc(cb: (blocks: GongwenBlock[], title: string) => void): void
  watchDeviceScenes(cb: (list: Scene[]) => void): void
}

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'update:open', v: boolean): void }>()

const docStore = useDocStore()
const quickEl = ref<HTMLDetailsElement | null>(null)
const closeQuick = (): void => quickEl.value?.removeAttribute('open')

let engine: PanelEngine | null = null
let styleEl: HTMLStyleElement | null = null

/** 面板只认 store 里的文档：舞台排的是同一份，不会出现"排一段、演一段" */
const seed = () => ({
  blocks: docStore.blocks,
  title: docStore.name,
  raw: docStore.text,
  /* 刷新后 store 里可能已有上次的剧本：接回来，别让面板用空数组把它冲掉 */
  scenes: docStore.scenes,
})

/** body 上的开关既控制面板滑入，也控制舞台让位（见 panel.css） */
watch(
  () => props.open,
  (v) => document.body.classList.toggle('panel-open', v),
  { immediate: true },
)

const onAsk = (e: Event): void => {
  const detail = (e as CustomEvent<{ quote?: string; p?: number }>).detail
  if (!detail?.quote) return
  emit('update:open', true)
  const chatBtn = document.querySelector<HTMLButtonElement>('.panes button[data-pane="chat"]')
  chatBtn?.click()
  window.setTimeout(() => {
    const inp = document.getElementById('chatInput') as HTMLInputElement | null
    if (!inp) return
    const pLabel = typeof detail.p === 'number' ? `第${detail.p + 1}段` : ''
    inp.value = `关于${pLabel}「${detail.quote}」：`
    inp.focus()
  }, 60)
}

onMounted(async () => {
  window.addEventListener('xiyue:ask', onAsk)
  styleEl = document.createElement('style')
  styleEl.dataset.panel = '1'
  styleEl.textContent = panelCss
  document.head.appendChild(styleEl)
  engine = (await import('@/device/engine.js')) as unknown as PanelEngine
  // 先建档再注册：startPanel 把 store 的正文灌进引擎，
  // 注册时的首次回放才是同一份，而不是一份空文档
  engine.startPanel(seed())
  engine.watchDeviceDoc((blocks, title) => docStore.adopt(blocks, title))
  engine.watchDeviceScenes((list) => docStore.setScenes(list))

  /* 以前这里会在挂载 1.2s 后替用户自动排一场。
     那正是"我都没编排，怎么 3D 效果都有了"的来源：打开页面就在烧模型、
     就在演一场用户没要求的戏。现在编排只由用户按「开始编排」触发。 */
})

watch(
  () => docStore.blocks,
  () => engine?.setPanelDoc(seed()),
)

onBeforeUnmount(() => {
  window.removeEventListener('xiyue:ask', onAsk)
  engine?.stopPanel()
  engine = null
  document.body.classList.remove('panel-open')
  styleEl?.remove()
  styleEl = null
})
</script>

<template>
  <aside class="panel">
    <div class="panes">
      <button data-pane="chat" class="on">编排台<em id="chatDot" hidden></em></button>
      <button data-pane="script">剧本<b id="paneCount">0</b></button>
      <button data-pane="art">产物</button>
      <button data-pane="more">资料</button>
      <RouterLink to="/console" class="pane-link" title="工作台：换文档 / 看产物">▤</RouterLink>
      <button class="pane-fold" title="收起编排台（Esc）" @click="emit('update:open', false)">»</button>
    </div>

    <div class="orchestration-bar">
      <span id="orchestrationStatus" role="status">尚未编排</span>
      <div class="orchestration-actions">
        <button type="button" class="ghost" id="btnOrchestrate">开始编排</button>
        <button type="button" class="ghost" id="btnPlayScore" hidden>播放全篇</button>
      </div>
    </div>

    <!-- 编排台：对话流 + 底部输入。整页只此一个输入框 -->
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
        <input id="chatInput" aria-label="编排指令" placeholder="例如：突出时限，语气克制一些" />
        <button id="chatSend" title="发送（Enter）">↑</button>
      </div>
    </section>

    <!-- 剧本：一行一幕，点开就地调参 -->
    <section class="pane" id="pane-script" hidden>
      <div id="sceneList" class="scenes"></div>
      <details class="analysis-box" id="analysisBox" hidden>
        <summary><span class="arrow">▶</span>模型读懂了什么</summary>
        <div class="ab-body" id="analysisBody"></div>
      </details>

      <!-- 效果库放在剧本面板里：改一幕时就在手边，不用切到「资料」里翻折叠。
           字效（char）改"字怎么动"，批阅/印记（mark）改"纸上多一笔"。 -->
      <details class="fold" id="fxLib">
        <summary>
          效果库 · <b id="skillCount">0</b> 个
          <span>点卡片套到当前幕所在段落；批阅与印记直接落在纸上</span>
        </summary>
        <div class="skill-grid" id="skillGrid"></div>
      </details>
    </section>

    <!-- 产物：解析出来能回原文的条目。点一条直接进阅读器停在那一句。
         它和其余三页共用 panel.css 与 tokens.css，不另立配色。 -->
    <section class="pane" id="pane-art" hidden>
      <ArtifactsPane />
    </section>

    <!-- 资料：导出与能力开关 -->
    <section class="pane" id="pane-more" hidden>
      <details class="fold">
        <summary>SKILL 描述文件<span>与编排协议字段对齐</span></summary>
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

  <button v-if="!open" class="panel-tab" title="打开编排台" @click="emit('update:open', true)">编排台</button>

  <div class="toast" id="toast"></div>
</template>
