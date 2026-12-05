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
  policySource?: string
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

const W = 250
const tip = ref<TipDetail | null>(null)
const tipKey = ref(0)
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
  tipKey.value += 1
  void place()
}

onMounted(() => window.addEventListener('xiyue:tip', onTip as EventListener))
onBeforeUnmount(() => window.removeEventListener('xiyue:tip', onTip as EventListener))
</script>

<template>
  <div v-if="tip" :key="tipKey" ref="box" class="note-tip" :data-type="tip.type" :data-kind="tip.kind || 'term'"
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
        <span class="nt-hint">{{ tip.source === 'defined' ? '原文定义' : tip.source === 'llm' ? '语境释义' : '政策词典' }}</span>
      </header>
      <p class="nt-body">{{ tip.gloss }}</p>
      <p v-if="tip.policySource" class="nt-policy">依据：{{ tip.policySource }}</p>
      <p v-else class="nt-quote">点击文稿角标可固定查看</p>
    </template>
  </div>
</template>

<style scoped>
.note-tip {
  position: fixed;
  z-index: 2400;
  max-height: 58vh;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 11px 13px 12px 15px;
  border: 1px solid rgba(229, 180, 92, 0.42);
  border-radius: 12px;
  background: linear-gradient(145deg, rgba(22, 28, 42, 0.94), rgba(11, 15, 24, 0.97));
  backdrop-filter: blur(14px);
  color: #eef2f9;
  font: 11.5px/1.65 -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.16),
    inset 0 -1px 0 rgba(0, 0, 0, 0.4),
    0 8px 18px rgba(0, 0, 0, 0.35),
    0 24px 48px -10px rgba(0, 0, 0, 0.68),
    0 0 26px rgba(229, 180, 92, 0.16);
  transform-origin: left center;
  transform-style: preserve-3d;
  animation: tip-3d-in 0.36s cubic-bezier(0.22, 1, 0.36, 1) both;
  pointer-events: none;
}
.note-tip::before {
  content: '';
  position: absolute;
  left: 0;
  top: 9px;
  bottom: 9px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: linear-gradient(180deg, #ffd17a, #c78622);
  box-shadow: 0 0 12px rgba(229, 180, 92, 0.75);
}
.note-tip::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(115deg, transparent 20%, rgba(255, 255, 255, 0.18) 45%, transparent 68%);
  transform: translateX(-110%);
  animation: tip-shimmer 0.65s ease-out 0.08s both;
  pointer-events: none;
}
.note-tip[data-kind='owner'] {
  border-color: rgba(74, 212, 192, 0.4);
}
.note-tip[data-kind='owner']::before {
  background: linear-gradient(180deg, #5ef0da, #239684);
  box-shadow: 0 0 12px rgba(74, 212, 192, 0.7);
}
.note-tip[data-kind='risk'] {
  border-color: rgba(239, 98, 86, 0.45);
}
.note-tip[data-kind='risk']::before {
  background: linear-gradient(180deg, #ff7b6e, #b83327);
  box-shadow: 0 0 12px rgba(239, 98, 86, 0.75);
}
.note-tip[data-kind='note']::before {
  background: linear-gradient(180deg, #a6b2c6, #657185);
  box-shadow: 0 0 8px rgba(166, 178, 198, 0.5);
}
.note-tip[data-type='term'] {
  border-color: rgba(116, 172, 255, 0.46);
  background: linear-gradient(145deg, rgba(18, 28, 48, 0.95), rgba(10, 16, 28, 0.98));
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.16),
    0 8px 18px rgba(0, 0, 0, 0.35),
    0 24px 48px -10px rgba(0, 0, 0, 0.7),
    0 0 28px rgba(96, 160, 255, 0.22);
}
.note-tip[data-type='term']::before {
  background: linear-gradient(180deg, #8ec0ff, #3b76d4);
  box-shadow: 0 0 14px rgba(116, 172, 255, 0.8);
}
.nt-policy {
  margin: 7px 0 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: rgba(116, 172, 255, 0.12);
  border: 1px solid rgba(116, 172, 255, 0.26);
  color: #a8cdff;
  font-size: 10.5px;
  line-height: 1.5;
  word-break: break-word;
}
@keyframes tip-3d-in {
  0% {
    opacity: 0;
    transform: perspective(800px) rotateX(-18deg) rotateY(22deg) translate3d(0, 14px, -36px) scale(0.9);
  }
  65% {
    opacity: 1;
    transform: perspective(800px) rotateX(4deg) rotateY(-5deg) translate3d(0, -3px, 14px) scale(1.02);
  }
  100% {
    opacity: 1;
    transform: perspective(800px) rotateX(2.5deg) rotateY(-3.5deg) translate3d(0, 0, 0) scale(1);
  }
}
@keyframes tip-shimmer {
  to {
    transform: translateX(120%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .note-tip {
    animation: none;
  }
  .note-tip::after {
    display: none;
  }
}
.note-tip header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}
.nt-chip {
  padding: 0 6px;
  height: 18px;
  line-height: 18px;
  border-radius: 4px;
  background: rgba(229, 180, 92, 0.18);
  color: #ffd584;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
}
.nt-chip[data-kind='owner'] {
  background: rgba(74, 212, 192, 0.18);
  color: #7df2df;
}
.nt-chip[data-kind='risk'] {
  background: rgba(239, 98, 86, 0.2);
  color: #ff9c92;
}
.nt-chip[data-kind='note'] {
  background: rgba(166, 178, 198, 0.18);
  color: #d2dbe8;
}
.nt-chip[data-kind='term'] {
  background: rgba(116, 172, 255, 0.2);
  color: #9ec8ff;
  letter-spacing: 0.02em;
}
.nt-hint {
  font-size: 9.5px;
  letter-spacing: 0.08em;
  color: #94a2b8;
}
.nt-body {
  margin: 0;
  color: #eef2f9;
  word-break: break-word;
}
.nt-body.none {
  color: #8b98ae;
}
.nt-quote {
  margin: 6px 0 0;
  padding-top: 5px;
  border-top: 1px dashed rgba(255, 255, 255, 0.14);
  color: #9aa8bf;
  font-size: 10.5px;
  line-height: 1.5;
  word-break: break-word;
}
</style>
