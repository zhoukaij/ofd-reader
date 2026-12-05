<script setup lang="ts">
/**
 * 阅读器里的就地工具：划词解释 + 文内查找。
 *
 * 为什么不做成右栏页面：产物面板（要点/任务/时间轴/检索）在主界面的编排台里，
 * 属于「读之前先看全局」；阅读器这一层只处理"看到某个词、想马上知道"的即时动作。
 * 把二者塞进同一块右栏，会出现"读正文时右栏也在读正文"的双份界面。
 *
 * 也不用另立配色：整个组件 Teleport 进 #reader，直接继承那一层声明好的亮场令牌。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { api } from '@/api'
import type { GlossResult, ParagraphIn, SearchHit } from '@/api/types'
import { blockText } from '@/lib/gongwen'
import { useDocStore } from '@/stores/doc'

defineOptions({ name: 'ReadingTools' })

const docStore = useDocStore()
const paragraphs = computed<ParagraphIn[]>(() =>
  docStore.blocks.map((b) => ({ k: b.k, t: blockText(b) })),
)

/* ---------------- 解释卡 ---------------- */

const gloss = ref<GlossResult | null>(null)
const glossPos = ref({ left: 0, top: 0 })
const glossTilt = ref({ rx: 0, ry: 0, gx: 50, gy: 20 })
const GLOSS_W = 312

function onGlossMove(e: MouseEvent): void {
  const el = e.currentTarget as HTMLElement | null
  if (!el) return
  const r = el.getBoundingClientRect()
  const nx = (e.clientX - r.left) / Math.max(1, r.width)
  const ny = (e.clientY - r.top) / Math.max(1, r.height)
  glossTilt.value = {
    rx: Number(((0.5 - ny) * 8).toFixed(2)),
    ry: Number(((nx - 0.5) * 10).toFixed(2)),
    gx: Math.round(nx * 100),
    gy: Math.round(ny * 100),
  }
}

function onGlossLeave(): void {
  glossTilt.value = { rx: 0, ry: 0, gx: 50, gy: 20 }
}

function openPolicySource(): void {
  if (!gloss.value) return
  window.dispatchEvent(
    new CustomEvent('xiyue:policy', {
      detail: { term: gloss.value.term, policySource: gloss.value.policySource || '' },
    }),
  )
}

function placeAt(left: number, top: number): void {
  /* 左边是目录栏：释义卡压上去会把章节名盖住，而且看起来像"卡在缝里"。
     宽屏时把左界推到目录右侧，窄屏（目录收到底部）就不推。 */
  const rail = window.innerWidth > 900
    ? (document.querySelector('#rcontents')?.getBoundingClientRect().width ?? 180) + 12
    : 12
  glossPos.value = {
    left: Math.min(Math.max(left, rail), window.innerWidth - GLOSS_W - 12),
    top: Math.min(Math.max(top, 62), window.innerHeight - 210),
  }
}

async function explain(word: string, rect: DOMRect | null, p?: number): Promise<void> {
  const term = word.trim()
  if (!term) return
  placeAt(rect ? rect.left : window.innerWidth / 2 - GLOSS_W / 2, rect ? rect.bottom + 10 : 110)
  gloss.value = { ok: false, term: term.slice(0, 40), gloss: '', source: 'none', note: '查询中…' }
  const ctx = typeof p === 'number' ? (paragraphs.value[p]?.t ?? term) : term
  try {
    gloss.value = await api.reader.gloss(paragraphs.value, term.slice(0, 40), ctx)
  } catch (e) {
    gloss.value = { ok: false, term, gloss: '', source: 'none', note: (e as Error).message }
  }
}

/* ---------------- 文内查找 ---------------- */

interface FindState {
  q: string
  hits: SearchHit[]
  i: number
}

const find = ref<FindState | null>(null)
const finding = ref(false)

async function search(raw: string): Promise<void> {
  const q = raw.trim()
  if (!q) return
  find.value = { q, hits: [], i: 0 }
  finding.value = true
  try {
    const res = await api.reader.search(paragraphs.value, q.slice(0, 60), 'doc', null)
    find.value = { q, hits: res.hits, i: 0 }
    if (res.hits.length) go(0)
  } catch {
    find.value = { q, hits: [], i: 0 }
  } finally {
    finding.value = false
  }
}

function go(i: number): void {
  const f = find.value
  if (!f || !f.hits.length) return
  const n = (i + f.hits.length) % f.hits.length
  f.i = n
  const h = f.hits[n]
  window.dispatchEvent(new CustomEvent('xiyue:locate', { detail: h }))
}

function closeFind(): void {
  find.value = null
}

/* ---------------- 事件接线 ---------------- */

const onExplain = (e: Event): void => {
  const d = (e as CustomEvent<{ quote?: string; p?: number }>).detail
  const sel = window.getSelection()
  const rect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null
  if (d?.quote) void explain(d.quote, rect && rect.width ? rect : null, d.p)
}

const onSearch = (e: Event): void => {
  const d = (e as CustomEvent<{ quote?: string }>).detail
  if (d?.quote) void search(d.quote)
}

/** 正文角标点击：引擎把词条本体一起带过来，不用再查一次词典 */
const onTerm = (e: Event): void => {
  const d = (e as CustomEvent<{ term?: string; gloss?: string; source?: string; level?: string; x?: number; y?: number }>).detail
  if (!d?.term || !d.gloss) return
  /* 悬停卡和这张释义卡说的是同一件事，点开就把小的收掉，别让两张卡并排站着 */
  window.dispatchEvent(new CustomEvent('xiyue:tip', { detail: null }))
  placeAt(d.x != null ? d.x - 40 : 40, (d.y ?? 80) + 14)
  gloss.value = {
    ok: true,
    term: d.term,
    gloss: d.gloss,
    source: (d.source as GlossResult['source']) ?? 'glossary',
    level: d.level as GlossResult['level'],
    note: d.source === 'defined' ? '原文自带定义。' : '词典释义，非本文原文。',
  }
}

const onDocDown = (e: MouseEvent): void => {
  const t = e.target as HTMLElement | null
  if (t?.closest?.('.rt-gloss,.rt-find')) return
  if (t?.closest?.('.anno-bar')) return
  gloss.value = null
}

onMounted(() => {
  window.addEventListener('xiyue:explain', onExplain)
  window.addEventListener('xiyue:search', onSearch)
  window.addEventListener('xiyue:term', onTerm)
  document.addEventListener('mousedown', onDocDown)
})

onBeforeUnmount(() => {
  window.removeEventListener('xiyue:explain', onExplain)
  window.removeEventListener('xiyue:search', onSearch)
  window.removeEventListener('xiyue:term', onTerm)
  document.removeEventListener('mousedown', onDocDown)
})
</script>

<template>
  <Teleport to="body">
    <!-- 释义卡：贴着刚才选中的那句话，3D 悬浮 + 随指针微倾 -->
    <div v-if="gloss" class="rt-gloss" role="dialog" aria-label="词语解释"
      :style="{
        left: glossPos.left + 'px',
        top: glossPos.top + 'px',
        width: GLOSS_W + 'px',
        zIndex: 2500,
        '--rx': glossTilt.rx + 'deg',
        '--ry': glossTilt.ry + 'deg',
        '--gx': glossTilt.gx + '%',
        '--gy': glossTilt.gy + '%',
      }"
      @mousemove="onGlossMove"
      @mouseleave="onGlossLeave">
      <header>
        <b>{{ gloss.term }}</b>
        <span class="src" :data-src="gloss.source">
          {{ gloss.source === 'defined' ? '原文定义' : gloss.source === 'glossary' ? '词典' : gloss.source === 'llm' ? '语境释义' : '未收录' }}
        </span>
        <button type="button" aria-label="关闭解释" @click="gloss = null">✕</button>
      </header>
      <p v-if="gloss.gloss">{{ gloss.gloss }}</p>
      <p v-else class="none">{{ gloss.note }}</p>
      <div v-if="gloss.policySource || gloss.ok" class="rt-policy">
        <span>依据：{{ gloss.policySource || '结合当前公文语境' }}</span>
        <button type="button" class="rt-pol-btn" @click="openPolicySource">查看原文件 ↗</button>
      </div>
      <footer v-if="gloss.near?.length">相近：{{ gloss.near.join(' / ') }}</footer>
    </div>

    <!-- 文内查找：底部一条，↑↓ 在命中之间走，不打开右栏 -->
    <div v-if="find" class="rt-find" role="search" style="z-index: 2500">
      <span class="q">「{{ find.q.length > 14 ? find.q.slice(0, 14) + '…' : find.q }}」</span>
      <span class="n">
        <template v-if="finding">查找中…</template>
        <template v-else-if="find.hits.length">{{ find.i + 1 }} / {{ find.hits.length }}</template>
        <template v-else>没有找到</template>
      </span>
      <button type="button" :disabled="!find.hits.length" title="上一处（Shift+Enter）" @click="go(find.i - 1)">↑</button>
      <button type="button" :disabled="!find.hits.length" title="下一处（Enter）" @click="go(find.i + 1)">↓</button>
      <button type="button" class="x" aria-label="关闭查找" @click="closeFind">✕</button>
    </div>
  </Teleport>
</template>

<style scoped>
.rt-gloss {
  position: fixed;
  z-index: 2500;
  padding: 12px 14px 13px 16px;
  border: 1px solid rgba(116, 172, 255, 0.44);
  border-radius: 12px;
  background:
    radial-gradient(200px circle at var(--gx, 50%) var(--gy, 20%), rgba(116, 172, 255, 0.22), transparent 65%),
    linear-gradient(145deg, rgba(20, 28, 46, 0.95), rgba(10, 15, 26, 0.98));
  backdrop-filter: blur(16px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.16),
    inset 0 -1px 0 rgba(0, 0, 0, 0.45),
    0 10px 20px rgba(0, 0, 0, 0.38),
    0 26px 52px -12px rgba(0, 0, 0, 0.72),
    0 0 30px rgba(96, 160, 255, 0.22);
  color: #eef2f9;
  font-size: 12px;
  line-height: 1.75;
  overflow: hidden;
  transform: perspective(800px) rotateX(var(--rx, 2.5deg)) rotateY(var(--ry, -3.5deg));
  transition: transform 0.16s ease-out, box-shadow 0.2s ease;
  animation: gloss-3d-in 0.36s cubic-bezier(0.22, 1, 0.36, 1) both;
}
.rt-gloss::before {
  content: '';
  position: absolute;
  left: 0;
  top: 10px;
  bottom: 10px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: linear-gradient(180deg, #8ec0ff, #3b76d4);
  box-shadow: 0 0 14px rgba(116, 172, 255, 0.85);
}
.rt-policy {
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: rgba(116, 172, 255, 0.12);
  border: 1px solid rgba(116, 172, 255, 0.26);
  color: #a8cdff;
  font-size: 10.5px;
  line-height: 1.5;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rt-pol-btn {
  align-self: flex-start;
  height: 22px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid rgba(229, 180, 92, 0.45);
  background: rgba(229, 180, 92, 0.16);
  color: #ffd584;
  font-size: 10.5px;
  cursor: pointer;
}
.rt-pol-btn:hover {
  background: rgba(229, 180, 92, 0.3);
  color: #fff;
}
@keyframes gloss-3d-in {
  0% {
    opacity: 0;
    transform: perspective(900px) rotateX(-14deg) rotateY(16deg) translate3d(0, 10px, -26px) scale(0.94);
  }
  65% {
    opacity: 1;
    transform: perspective(900px) rotateX(2deg) rotateY(-2deg) translate3d(0, -2px, 10px) scale(1.01);
  }
  100% {
    opacity: 1;
    transform: perspective(900px) rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg));
  }
}
@media (prefers-reduced-motion: reduce) {
  .rt-gloss {
    animation: none;
    transform: none;
    transition: none;
  }
}
.rt-gloss header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 5px;
}
.rt-gloss header b {
  font-size: 13px;
  color: #ffffff;
  letter-spacing: 0.02em;
}
.rt-gloss .src {
  font-size: 9.5px;
  padding: 1px 6px;
  border-radius: 4px;
  color: #9ec8ff;
  background: rgba(116, 172, 255, 0.18);
}
.rt-gloss .src[data-src='defined'] {
  color: #7df2df;
  background: rgba(74, 212, 192, 0.18);
}
.rt-gloss header button {
  margin-left: auto;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: #b4c0d4;
  font-size: 10px;
  cursor: pointer;
}
.rt-gloss header button:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.18);
}
.rt-gloss p {
  margin: 0;
  color: #e6ecf7;
}
.rt-gloss p.none {
  color: #98a6be;
}
.rt-gloss footer {
  margin-top: 5px;
  font-size: 10px;
  color: var(--dim);
}

.rt-find {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  z-index: 25;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px 7px 12px;
  border: 1px solid var(--line2);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: 0 12px 30px -14px rgba(72, 56, 28, 0.45);
  color: var(--txt);
  font-size: 11px;
}
.rt-find .q {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--sub);
}
.rt-find .n {
  font: 10.5px var(--mono);
  color: var(--muted);
  min-width: 54px;
  text-align: center;
}
.rt-find button {
  width: 24px;
  height: 24px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--raise-1);
  color: var(--sub);
  font-size: 11px;
  cursor: pointer;
}
.rt-find button:hover:not(:disabled) {
  color: var(--txt);
  background: var(--raise-2);
}
.rt-find button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.rt-find button.x {
  border-color: transparent;
  background: transparent;
  color: var(--dim);
}
</style>
