<script setup lang="ts">
import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import StageHost from '@/components/StageHost.vue'
import SpatialReading, { type ReadingSheet } from '@/components/SpatialReading.vue'
import ReadingTools from '@/components/ReadingTools.vue'
import NoteTip from '@/components/NoteTip.vue'
import AnnoBar from '@/components/AnnoBar.vue'
import ContextMenu from '@/components/ContextMenu.vue'
import PolicyModal from '@/components/PolicyModal.vue'
import Panel from '@/panel/Panel.vue'
import { useDocStore, type Scene } from '@/stores/doc'
import { blockText } from '@/lib/gongwen'
import { useAnnoStore } from '@/stores/anno'
import type { AnnoKind, SelectionAnchor } from '@/lib/annotations'
import { shortcutBlocked } from '@/lib/keys'
import type { StageDoc } from '@/stage/model/typeset'

/**
 * 演出页 —— 现在也是首页。
 *
 * 为什么合并：以前「编排」在纸页（/）、「3D 演出」在另一个路由，
 * 编完还得点一次「3D 演出」才看得到效果，等于编排的结果和展示是两件事。
 * 现在只有这一个主界面：3D 舞台在中间演，编排台在右侧说话，
 * 编完直接换纸重演，没有第二次点击。
 *
 * 三条接线：
 *   1. 文档来自 stores/doc（舞台与编排台同一份，不允许各读各的）；
 *   2. 编排台派发 xiyue:panel / xiyue:stage-play，舞台接住，不互相 import；
 *   3. 引擎是单例且依赖常驻 DOM，组件走 KeepAlive，离开只暂停不销毁。
 */
defineOptions({ name: 'StageView' })

interface Engine {
  startStage(): Promise<void>
  stopStage(): void
  resumeStage(): void
  openReaderMode(): void
  setStageDoc(doc: StageDoc | null): void
  setStageScenes(list: Scene[]): void
  playScene(n: number): void
  auditionScene(n: number): void
  locateScene(n: number): void
  locateParagraph(p: number): void
  getReadingSheet(): ReadingSheet | null
  markReadingText(notes: {
    p: number
    terms: string[]
    annos?: { id?: string; start: number; len: number; quote: string; kind?: string; label?: string; text?: string }[]
  }[]): void
  /** 术语角标：右栏产物面板推下来的词表，由引擎画在当前纸上 */
  markTerms(list: unknown[]): void
  /** 产物条目 → 纸上那一句（比段落级定位更精确） */
  focusReadingSpan(p: number, start: number, len: number, quote: string): void
  /** 当前选区换算成「第几段第几个字」；手动批注工具条用 */
  readingSelection(): SelectionAnchor | null
  /** 批注落定后若焦点在别的段，放开它（跳页会让人选的字离开视野） */
  clearParagraphFocus(): void
  startTargetPick(n: number): void
  resetStage(): void
  holdStage(): void
  refreshStageLayout(): void
  stageState: { doc?: unknown; focusP?: number | null }
}

const route = useRoute()
const router = useRouter()
const docStore = useDocStore()
const annoStore = useAnnoStore()
/** 编排台默认打开：打开就要能编，不用先找入口 */
const panelOpen = ref(window.innerWidth >= 1100)
const readingSheet = shallowRef<ReadingSheet | null>(null)
/* 引擎钉住的段落号：null = 没有聚焦。批注与关联都跟着它走，
   所以这里必须是引擎那份状态的回声，不能自己算。
   range 是"这一节"的全部段落（点标题时会有多段），批注按整节展开。 */
const focusedP = ref<number | null>(null)
const focusedRange = ref<number[] | null>(null)
let engine: Engine | null = null
let timer: number | null = null
let pendingRead = false
let pendingTerms: unknown[] | null = null

function waitDoc(m: Engine, timeout = 20_000): Promise<boolean> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const tick = (): void => {
      if (m.stageState?.doc) return resolve(true)
      if (Date.now() - t0 > timeout) return resolve(false)
      timer = window.setTimeout(tick, 120)
    }
    tick()
  })
}

async function start(): Promise<Engine> {
  if (engine) return engine
  const m = (await import('@/stage/engine.js')) as unknown as Engine
  engine = m
  // 启动前先塞文档与剧本：boot() 靠它们判断"上纸开演"还是"空场"。
  // 剧本没有就不起幕 —— 纸摆出来等人编排，不演一场用户没要求的戏。
  m.setStageDoc(docStore.doc)
  m.setStageScenes(docStore.scenes)
  await m.startStage()
  return m
}

/** 空场里的唯一动作：用户明确要示例，才把示例正文放进 store */
async function loadSample(): Promise<void> {
  const { DEFAULT_DOC_TEXT } = await import('@/lib/gongwen')
  docStore.loadText(DEFAULT_DOC_TEXT)
}

async function enterRead(): Promise<void> {
  const m = await start()
  // 文档没排完就开阅读器会拿到空栈：等 doc 就绪
  if (!(await waitDoc(m))) return
  m.openReaderMode()
}

function syncReadingSheet(): void {
  readingSheet.value = engine?.getReadingSheet() ?? null
}

function locateParagraph(p: number): void {
  engine?.locateParagraph(p)
}

function markReadingText(notes: {
  p: number
  terms: string[]
  annos?: { id?: string; start: number; len: number; quote: string; kind?: string; label?: string; text?: string }[]
}[]): void {
  engine?.markReadingText(notes)
}

/* ---------------- 手动批注 ----------------
   选区换算留在舞台引擎里（那里有段落→字形的映射），工具条只负责界面。
   加完批注不改翻页、不改聚焦：段落可能跨页，焦点会跳到段落起始页，
   人明明在第 2 页选的字，画面却跳回第 1 页——批注卡和标记都落在别处。
   若此刻正聚焦在别的段（右栏只展开那一段，新批注会被挡住），就把聚焦放开，
   回到"整页批注"：新加的那条立刻可见。 */
function resolveSelection(): SelectionAnchor | null {
  return engine?.readingSelection?.() ?? null
}

function onAnnoAdded(p: number): void {
  const focused = engine?.stageState?.focusP ?? null
  if (focused != null && focused !== p) engine?.clearParagraphFocus?.()
}

/* ---------------- 演示用批注 ----------------
   纸边那道竖标记、悬停卡，都要有一条真批注才看得见。
   四类各给一条样例，落在不同页：演示时翻到哪一页都至少能看到一个记号，
   也能说明「记号颜色 = 批注类别」这件事。
   逐条补齐而不是「有批注就整份跳过」——升级样例时，老用户原有的批注不动，
   缺的那几条补上；用户删掉的那条不会被重新塞回来（flag 已置）。 */
const DEMO_ANNOS: { quote: string; kind: AnnoKind; text: string }[] = [
  { quote: '每周五17:00前报送市水源地保护办公室', kind: 'deadline', text: '周五 17:00 截止，逾期会被通报' },
  { quote: '重大隐患整改率必须达到100%', kind: 'risk', text: '硬指标，验收时逐源核对' },
  { quote: '35眼机井的密封性与水质', kind: 'note', text: '管龄超20年的先检，别等渗了才查' },
  { quote: '市农业农村局负责农业面源污染治理', kind: 'owner', text: '跨部门，得和水利、住建对一次边界' },
  { quote: '生活污水未经处理直排入库', kind: 'risk', text: '取水口上游3公里，这条必须截污' },
  { quote: '瞒报漏报的，依法依规严肃追责问责', kind: 'risk', text: '追责条款，汇报口径要统一' },
]
const DEMO_FLAG = 'xiyue.anno.demo.v2'

function seedDemoAnnos(): void {
  if (localStorage.getItem(DEMO_FLAG)) return
  /* 正文还没到就先不落标记：空场时置了标记，等用户真载入示例就再也补不上了 */
  if (!docStore.blocks.length) return
  let added = 0
  for (const item of DEMO_ANNOS) {
    if (annoStore.list.some((a) => a.quote === item.quote)) continue
    const p = docStore.blocks.findIndex((b) => blockText(b).includes(item.quote))
    if (p < 0) continue
    const start = blockText(docStore.blocks[p]).indexOf(item.quote)
    if (annoStore.add({ p, start, len: item.quote.length, quote: item.quote, kind: item.kind, text: item.text })) added++
  }
  if (added) localStorage.setItem(DEMO_FLAG, '1')
}

/* 划词「解释 / 检索」：浮条只负责触发，处理在右栏产物面板（它持有解析结果与检索接口） */
function onExplainSelection(a: SelectionAnchor): void {
  window.dispatchEvent(new CustomEvent('xiyue:explain', { detail: { quote: a.quote, p: a.p, start: a.start } }))
}

function onSearchSelection(a: SelectionAnchor): void {
  window.dispatchEvent(new CustomEvent('xiyue:search', { detail: { quote: a.quote, p: a.p, start: a.start } }))
}

function onAskSelection(a: SelectionAnchor): void {
  window.dispatchEvent(new CustomEvent('xiyue:ask', { detail: { quote: a.quote, p: a.p, start: a.start } }))
}

/** 引擎钉住 / 放开某一段时回传，右栏批注据此只展开当前段 */
const onReadingFocus = (e: Event): void => {
  const detail = (e as CustomEvent<{ p: number; page: number; range?: number[] } | null>).detail
  focusedP.value = detail?.p ?? null
  focusedRange.value = detail ? detail.range ?? [detail.p] : null
}

/* ---------------- 解析产物 → 舞台 ----------------
   产物面板（panel/ArtifactsPane.vue）不能直接 import 引擎：那块 chunk 只在进舞台时动态加载。
   所以它派事件，这里接住再转给引擎 —— 与编排台同一套规矩。 */
const onLocateAnchor = (e: Event): void => {
  const d = (e as CustomEvent<{ p: number; start: number; len: number; quote: string }>).detail
  if (!d || typeof d.p !== 'number') return
  // 先按段落定位（保证翻到正确的页、聚焦该段），再把高亮收到具体那一句
  locateParagraph(d.p)
  engine?.focusReadingSpan(d.p, d.start, d.len, d.quote)
}

const onTerms = (e: Event): void => {
  const list = (e as CustomEvent<unknown[]>).detail ?? []
  pendingTerms = list
  engine?.markTerms(list)
}

/* 编排台「产物」页点条目 → 打开阅读器并停在那一句。
   产物在主界面，点的时候阅读器通常还没开，所以先开再定位。
   openReader() 是同步建页的，等两帧让排版落位，字符偏移才对得上。 */
const onOpenReaderAt = async (e: Event): Promise<void> => {
  const d = (e as CustomEvent<{ p: number; start: number; len: number; quote: string }>).detail
  if (!d || typeof d.p !== 'number') return
  await enterRead()
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  locateParagraph(d.p)
  engine?.focusReadingSpan(d.p, d.start, d.len, d.quote)
}

/* ---------- 编排台 → 舞台 ---------- */
/** 引擎派发「打开编排台」：带 pane 时还要处理剧本 tab 的暂停 */
const onPanelReq = (e: Event): void => {
  panelOpen.value = true
  const pane = (e as CustomEvent<{ pane?: string }>).detail?.pane
  // 切到「剧本」= 用户在读幕表：左侧纸停在原地，切回编排台也不自动续演。
  // 只有点「从头演 / 试演」这类明确动作才通过 stage-play 事件重新起幕。
  if (pane === 'script') engine?.holdStage()
}
/** 「从头演」：舞台按幕号定位，连续演到片尾 */
const onStagePlay = (e: Event): void => {
  const from = Number((e as CustomEvent<{ from?: number }>).detail?.from ?? 0)
  engine?.playScene(from)
}
/** 「试演第 N 幕」：只演这一条，演完停在本幕尾帧 */
const onStageAudition = (e: Event): void => {
  const detail = (e as CustomEvent<{ at?: number; scenes?: Scene[] }>).detail
  const at = Number(detail?.at ?? 0)
  /* 改完效果立刻试演时，事件会带上最新剧本。
     必须先同步换掉舞台的 __scenes / 时间轴，再定位试演 ——
     否则纸上绑的还是旧 skill，而且随后的 store watch 会把刚起的幕归零打断。
     setStageScenes 内部有签名去重：watch 随后再来一次会因为签名相同直接跳过。 */
  if (engine && Array.isArray(detail?.scenes)) engine.setStageScenes(detail.scenes)
  engine?.auditionScene(at)
}
const onStageLocate = (e: Event): void => {
  const detail = (e as CustomEvent<{ at: number; scenes: Scene[] }>).detail
  engine?.setStageScenes(detail.scenes)
  engine?.locateScene(detail.at)
}
/** 「开始编排」：先把画面收回第一页并停演，别让旧戏替新剧本先演着 */
const onStageReset = (): void => {
  engine?.resetStage()
}
/** 「改作用文字」：把选字权交给舞台，纸上点哪句就是哪句 */
const onPickTarget = (e: Event): void => {
  const si = Number((e as CustomEvent<{ scene?: number }>).detail?.scene ?? 0)
  engine?.startTargetPick(si)
}
/** 面板里的「到工作台载入」：引擎不该知道路由，交给外壳转一手 */
const onGotoConsole = (): void => {
  void router.push('/console')
}
const onKey = (e: KeyboardEvent): void => {
  if (e.key !== 'Escape' || !panelOpen.value) return
  /* 在输入框里按 Esc 是「取消这次输入」，不是「把整个编排台关掉」 */
  if (shortcutBlocked(e.target)) return
  /* 有段落聚焦时，这一次 Esc 归引擎（先退聚焦）。否则「想放开这一段」
     会顺手把编排台也关了，一次按键做两件事。 */
  if (engine?.stageState?.focusP != null) return
  panelOpen.value = false
}

onMounted(async () => {
  if (route.query.read === '1') pendingRead = true
  /* 批注按文档指纹分组：先绑定当前正文，再挂载之后的任何批注都落在正确的那一份上 */
  annoStore.load()
  annoStore.bind(docStore.blocks)
  seedDemoAnnos()
  window.addEventListener('xiyue:panel', onPanelReq)
  window.addEventListener('xiyue:stage-play', onStagePlay)
  window.addEventListener('xiyue:stage-audition', onStageAudition)
  window.addEventListener('xiyue:stage-locate', onStageLocate)
  window.addEventListener('xiyue:stage-reset', onStageReset)
  window.addEventListener('xiyue:pick-target', onPickTarget)
  window.addEventListener('xiyue:goto-console', onGotoConsole)
  window.addEventListener('xiyue:reading-sheet', syncReadingSheet)
  window.addEventListener('xiyue:reading-focus', onReadingFocus)
  window.addEventListener('xiyue:locate', onLocateAnchor)
  window.addEventListener('xiyue:open-reader', onOpenReaderAt)
  window.addEventListener('xiyue:terms', onTerms)
  window.addEventListener('keydown', onKey)
  const m = await start()
  if (pendingTerms) m.markTerms(pendingTerms)
  if (pendingRead) {
    pendingRead = false
    await enterRead()
  }
})

/** 面板开合改变可用宽度：纸要按新的画幅重排，否则会被压到面板底下 */
watch(panelOpen, () => engine?.refreshStageLayout())

/** 装置页换了正文 / 换了编排结果：舞台要跟着换纸，而不是继续演上一份 */
watch(
  () => docStore.doc,
  (d) => {
    if (d && engine) engine.setStageDoc(d)
  },
)

/** 换正文就换一份批注：旧文档的批注留在存储里，但不能渲染到新文档上 */
watch(
  () => docStore.blocks,
  (bs) => {
    annoStore.bind(bs)
    seedDemoAnnos()
  },
)

watch(
  () => route.query.read,
  (v) => {
    if (v === '1') void enterRead()
  },
)

/**
 * 新编排到了：换时间轴，并从第一页重演。
 *
 * 只看 scenes 的变化不够 —— 同一份正文连编两次，幕往往一模一样，
 * 舞台会继续停在上一轮的位置，看起来像"编排没反应"。
 * sceneRev 记的是"人按了一次开始编排"这个事实。
 */
watch(
  () => docStore.sceneRev,
  () => {
    if (!engine) return
    engine.setStageScenes(docStore.scenes)
    /* 新剧本到了只换纸、不起幕：统一手动，点播放 / 从头演才动。
       以前这里有 playScene(0)，一编排完纸就自己演起来。 */
  },
)

onActivated(() => {
  // KeepAlive 回来时文档/剧本可能已经变了（用户在装置页换了正文或重跑编排）
  if (engine && docStore.doc) engine.setStageDoc(docStore.doc)
  if (engine) engine.setStageScenes(docStore.scenes)
  engine?.resumeStage()
  syncReadingSheet()
})
onDeactivated(() => {
  readingSheet.value = null
  engine?.stopStage()
})
onBeforeUnmount(() => {
  window.removeEventListener('xiyue:panel', onPanelReq)
  window.removeEventListener('xiyue:stage-play', onStagePlay)
  window.removeEventListener('xiyue:stage-audition', onStageAudition)
  window.removeEventListener('xiyue:stage-locate', onStageLocate)
  window.removeEventListener('xiyue:stage-reset', onStageReset)
  window.removeEventListener('xiyue:pick-target', onPickTarget)
  window.removeEventListener('xiyue:goto-console', onGotoConsole)
  window.removeEventListener('xiyue:reading-sheet', syncReadingSheet)
  window.removeEventListener('xiyue:reading-focus', onReadingFocus)
  window.removeEventListener('xiyue:locate', onLocateAnchor)
  window.removeEventListener('xiyue:open-reader', onOpenReaderAt)
  window.removeEventListener('xiyue:terms', onTerms)
  window.removeEventListener('keydown', onKey)
  if (timer) window.clearTimeout(timer)
})
</script>

<template>
  <StageHost />
  <Panel :open="panelOpen" @update:open="panelOpen = $event" />
  <SpatialReading v-if="docStore.hasDoc" :blocks="docStore.blocks" :layout="docStore.doc?.blocks"
    :paper="readingSheet" :focus="focusedP" :focus-range="focusedRange" @mark="markReadingText" @locate="locateParagraph" />
  <AnnoBar :resolve="resolveSelection" :explain="onExplainSelection" :search="onSearchSelection" @added="onAnnoAdded" />
  <ContextMenu :resolve="resolveSelection" :explain="onExplainSelection" :search="onSearchSelection" :ask="onAskSelection" @added="onAnnoAdded" />
  <!-- 阅读器里的就地工具：划词解释、文内查找。产物面板不在这一层，
       所以这两个动作的结果也在这一层就地给，不跳回右栏。 -->
  <ReadingTools />
  <!-- 纸面记号的就近预览（批注 / 术语）：永远压在纸上，所以不跟随舞台的暗场令牌 -->
  <NoteTip />
  <PolicyModal />

  <!-- 示例正文可以默认就位，但没编排过就只摆纸不出戏。
       大空态只在真的没有正文时出现；只有正文、没有剧本时，一条窄状态条就够，
       不在纸面上糊标题——那会把"还没开始"说成一件事。 -->
  <div v-if="!docStore.hasDoc" class="stage-standby">
    <div class="sb-t">还没有正文</div>
    <p class="sb-p">
      台子搭好了，纸上什么都没有。<br />
      在右侧说一句要演什么，或先载入一份公文。
    </p>
    <div class="sb-acts">
      <button class="sb-pri" @click="loadSample">用示例公文试一场</button>
      <RouterLink class="sb-ghost" to="/console">到工作台载入</RouterLink>
    </div>
  </div>
  <div v-else-if="!docStore.scenes.length" class="stage-note">
    <span class="dot"></span>未编排 · 在右侧点「开始编排」，排完点播放键开演
  </div>
</template>
