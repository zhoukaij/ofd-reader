<script setup lang="ts">
/**
 * 纸面记号的就近预览：批注 / 术语。
 *
 * 为什么不放在右栏：
 * 右栏是"这一页有几条"的清单，读到第三行想知道行尾那道竖条写了什么，
 * 还要在清单里按段号找一遍 —— 位置即语义，卡片就该贴着那个记号出来。
 *
 * 为什么不用 #reader 里的令牌：
 * 舞台页把 :root 换成了暗场，而这张卡永远压在纸上（纸是暖白的）。
 * 跟着令牌走会出现"夜场下一张黑卡贴在白纸上"。所以照 AnnoBar 的做法写死暖白。
 *
 * 为什么 pointer-events:none：
 * 它只是预览，不该挡住正文的划词与悬停。鼠标一离开记号，卡片自己就收。
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

interface TipDetail {
  type: 'anno' | 'term'
  /** 批注类别（anno）或词条来源（term） */
  kind?: string
  label?: string
  text?: string
  quote?: string
  term?: string
  gloss?: string
  source?: string
  /** 纸页左右缘的视口坐标：卡片贴在纸外，不压正文 */
  pr?: number
  pl?: number
  /** 兜底：没有任何纸页信息时按这个点往右摊 */
  x?: number
  /** 记号的顶端坐标 */
  y: number
}

const KIND_LABEL: Record<string, string> = {
  deadline: '时限',
  owner: '主体',
  risk: '风险',
  note: '备注',
}

const W = 238
const tip = ref<TipDetail | null>(null)
const box = ref<HTMLElement | null>(null)
const pos = ref({ left: 0, top: 0 })

async function place(): Promise<void> {
  const t = tip.value
  if (!t) return
  await nextTick()
  const h = box.value?.offsetHeight ?? 86
  /* 默认贴纸页右缘；若右栏展开或右边放不下就翻到纸的左缘。
     两边都放不下（窄屏）时夹在视口里 —— 宁可压住一点正文，也不能被右栏或屏幕外裁掉。 */
  const panelOpen = document.body.classList.contains('panel-open')
  const maxRight = panelOpen ? Math.max(260, window.innerWidth - 404) : window.innerWidth - 10
  const right = (t.pr ?? t.x ?? 0) + 10
  const left = (t.pl ?? 0) - W - 10
  const at = right + W > maxRight && left > 10 ? left : right
  pos.value = {
    left: Math.max(10, Math.min(at, maxRight - W)),
    top: Math.max(54, Math.min(t.y - 6, window.innerHeight - h - 12)),
  }
}

function onTip(e: Event): void {
  const d = (e as CustomEvent<TipDetail | null>).detail
  if (!d) {
    tip.value = null
    return
  }
  tip.value = d
  void place()
}

onMounted(() => window.addEventListener('xiyue:tip', onTip as EventListener))
onBeforeUnmount(() => window.removeEventListener('xiyue:tip', onTip as EventListener))
</script>

<template>
  <div v-if="tip" ref="box" class="note-tip" :data-type="tip.type"
    :style="{ left: pos.left + 'px', top: pos.top + 'px', width: W + 'px' }" role="note">
    <template v-if="tip.type === 'anno'">
      <header>
        <b class="nt-chip" :data-kind="tip.kind">{{ tip.label || KIND_LABEL[tip.kind || 'note'] || '批注' }}</b>
        <span class="nt-hint">我的批注</span>
      </header>
      <p v-if="tip.text" class="nt-body">{{ tip.text }}</p>
      <p v-else class="nt-body none">这条只标了位置，没写字。</p>
      <p class="nt-quote" :title="tip.quote">「{{ tip.quote }}」</p>
    </template>

    <template v-else>
      <header>
        <b class="nt-chip" data-kind="term">{{ tip.term }}</b>
        <span class="nt-hint">{{ tip.source === 'defined' ? '文内定义' : '词典释义' }}</span>
      </header>
      <p class="nt-body">{{ tip.gloss }}</p>
      <p class="nt-quote">点一下可以钉住这张卡</p>
    </template>
  </div>
</template>

<style scoped>
.note-tip {
  position: fixed;
  z-index: 2400;
  max-height: 58vh;
  overflow-y: auto;
  padding: 9px 11px 10px;
  border: 1px solid rgba(156, 108, 26, 0.3);
  border-radius: 8px;
  background: #fbf8f0;
  color: #23252a;
  font: 11.5px/1.65 -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  box-shadow: 0 2px 4px rgba(72, 56, 28, 0.1), 0 16px 32px -14px rgba(72, 56, 28, 0.45);
  pointer-events: none;
}
.note-tip[data-type='term'] {
  border-color: rgba(63, 95, 138, 0.3);
}
.note-tip header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}
.nt-chip {
  padding: 0 6px;
  height: 17px;
  line-height: 17px;
  border-radius: 4px;
  background: rgba(156, 108, 26, 0.13);
  color: #8a5f14;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
}
.nt-chip[data-kind='owner'] {
  background: rgba(35, 127, 114, 0.13);
  color: #1c6b60;
}
.nt-chip[data-kind='risk'] {
  background: rgba(174, 53, 44, 0.13);
  color: #99302a;
}
.nt-chip[data-kind='note'] {
  background: rgba(91, 100, 114, 0.14);
  color: #4d5561;
}
.nt-chip[data-kind='term'] {
  background: rgba(63, 95, 138, 0.12);
  color: #35547c;
  letter-spacing: 0.02em;
}
.nt-hint {
  font-size: 9.5px;
  letter-spacing: 0.08em;
  color: #9a927f;
}
.nt-body {
  margin: 0;
  color: #2c2f35;
  word-break: break-word;
}
.nt-body.none {
  color: #8a8d94;
}
.nt-quote {
  margin: 5px 0 0;
  padding-top: 5px;
  border-top: 1px dashed rgba(70, 54, 26, 0.16);
  color: #7b7f87;
  font-size: 10.5px;
  line-height: 1.5;
  word-break: break-word;
}
</style>
