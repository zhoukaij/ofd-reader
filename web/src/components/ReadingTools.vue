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
const GLOSS_W = 302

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
    <!-- 释义卡：贴着刚才选中的那句话，不抢正文 -->
    <div v-if="gloss" class="rt-gloss" role="dialog" aria-label="词语解释"
      :style="{ left: glossPos.left + 'px', top: glossPos.top + 'px', width: GLOSS_W + 'px', zIndex: 2500 }">
      <header>
        <b>{{ gloss.term }}</b>
        <span class="src" :data-src="gloss.source">
          {{ gloss.source === 'defined' ? '原文定义' : gloss.source === 'glossary' ? '词典' : gloss.source === 'llm' ? '语境释义' : '未收录' }}
        </span>
        <button type="button" aria-label="关闭解释" @click="gloss = null">✕</button>
      </header>
      <p v-if="gloss.gloss">{{ gloss.gloss }}</p>
      <p v-else class="none">{{ gloss.note }}</p>
      <footer v-if="gloss.policySource" class="rt-policy">依据：{{ gloss.policySource }}</footer>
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
  z-index: 24;
  padding: 10px 12px 11px;
  border: 1px solid var(--line2);
  border-radius: 9px;
  background: var(--surface);
  box-shadow: 0 10px 28px -12px rgba(72, 56, 28, 0.42);
  color: var(--txt);
  font-size: 12px;
  line-height: 1.75;
}
.rt-gloss header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 5px;
}
.rt-gloss header b {
  font-size: 12.5px;
  letter-spacing: 0.02em;
}
.rt-gloss .src {
  font-size: 9px;
  padding: 1px 5px;
  border-radius: 3px;
  color: var(--muted);
  background: var(--raise-2);
}
.rt-gloss .src[data-src='defined'] {
  color: var(--teal);
  background: rgba(35, 127, 114, 0.12);
}
.rt-gloss header button {
  margin-left: auto;
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--dim);
  font-size: 10px;
  cursor: pointer;
}
.rt-gloss header button:hover {
  color: var(--txt);
  background: var(--raise-2);
}
.rt-gloss p {
  margin: 0;
  color: var(--sub);
}
.rt-gloss p.none {
  color: var(--muted);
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
