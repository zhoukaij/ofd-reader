<script setup lang="ts">
import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import StageHost from '@/components/StageHost.vue'
import SpatialReading, { type ReadingSheet } from '@/components/SpatialReading.vue'
import Panel from '@/panel/Panel.vue'
import { useDocStore, type Scene } from '@/stores/doc'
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
  markReadingText(p: number, terms: string[]): void
  startTargetPick(n: number): void
  resetStage(): void
  holdStage(): void
  refreshStageLayout(): void
  stageState: { doc?: unknown }
}

const route = useRoute()
const router = useRouter()
const docStore = useDocStore()
/** 编排台默认打开：打开就要能编，不用先找入口 */
const panelOpen = ref(true)
const spatialMode = ref<'section' | 'tour' | null>(null)
const readingSheet = shallowRef<ReadingSheet | null>(null)
let engine: Engine | null = null
let timer: number | null = null
let pendingRead = false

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

function openSpatial(mode: 'section' | 'tour'): void {
  engine?.holdStage()
  spatialMode.value = spatialMode.value === mode ? null : mode
  syncReadingSheet()
}

function syncReadingSheet(): void {
  readingSheet.value = spatialMode.value ? engine?.getReadingSheet() ?? null : null
}

function locateParagraph(p: number): void {
  engine?.locateParagraph(p)
}

function markReadingText(p: number, terms: string[]): void {
  engine?.markReadingText(p, terms)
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
  panelOpen.value = false
}

onMounted(async () => {
  if (route.query.read === '1') pendingRead = true
  window.addEventListener('xiyue:panel', onPanelReq)
  window.addEventListener('xiyue:stage-play', onStagePlay)
  window.addEventListener('xiyue:stage-audition', onStageAudition)
  window.addEventListener('xiyue:stage-locate', onStageLocate)
  window.addEventListener('xiyue:stage-reset', onStageReset)
  window.addEventListener('xiyue:pick-target', onPickTarget)
  window.addEventListener('xiyue:goto-console', onGotoConsole)
  window.addEventListener('xiyue:reading-sheet', syncReadingSheet)
  window.addEventListener('keydown', onKey)
  await start()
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
})
onDeactivated(() => {
  spatialMode.value = null
  syncReadingSheet()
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
  window.removeEventListener('keydown', onKey)
  if (timer) window.clearTimeout(timer)
})
</script>

<template>
  <StageHost>
    <template #reading-modes>
      <div v-if="docStore.hasDoc" class="spatial-launch">
        <button type="button" :aria-pressed="spatialMode === 'section'" @click="openSpatial('section')">页边批注</button>
        <button type="button" :aria-pressed="spatialMode === 'tour'" @click="openSpatial('tour')">原文章节</button>
      </div>
    </template>
  </StageHost>
  <Panel :open="panelOpen" @update:open="panelOpen = $event" />
  <SpatialReading :mode="spatialMode" :blocks="docStore.blocks" :layout="docStore.doc?.blocks"
    :paper="readingSheet" @mark="markReadingText" @locate="locateParagraph" />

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

<style scoped>
.spatial-launch { display: flex; gap: 6px; flex: 0 0 auto; }
.spatial-launch button { display: inline-flex; white-space: nowrap; color: var(--gold); border-color: var(--gold-line); }
.spatial-launch button[aria-pressed=true] { background: var(--gold-soft); border-color: var(--gold); }
@media (max-width: 1100px) {
  .spatial-launch { position: fixed; top: 70px; left: 12px; }
  .spatial-launch button { background: var(--surface); }
}
</style>
