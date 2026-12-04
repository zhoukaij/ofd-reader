<script setup lang="ts">
/**
 * 编排台「产物」页：解析出来的要点 / 任务 / 时间轴 / 数据 / 术语 / 检索。
 *
 * 位置放在主界面，不放在阅读模式：
 *   产物是"先看全局、再决定读哪一段"的东西，进阅读器之前就该看得见。
 *   点任意一条 → 打开阅读器并定位到那一句（派 xiyue:open-reader，由外壳转给引擎）。
 *
 * 样式只读 panel.css 与 tokens.css：这是编排台的一页，不是另一块界面。
 * 内容全部来自 /api/reader/artifacts，前端不算任何字位与偏移。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api } from '@/api'
import type {
  Anchor,
  KeypointType,
  ParagraphIn,
  ReaderArtifacts,
  SearchHit,
  TermNote,
} from '@/api/types'
import { blockText } from '@/lib/gongwen'
import { useDocStore } from '@/stores/doc'

defineOptions({ name: 'ArtifactsPane' })

type Tab = 'key' | 'task' | 'time' | 'num' | 'term' | 'search'

const TABS: { id: Tab; label: string }[] = [
  { id: 'key', label: '要点' },
  { id: 'task', label: '任务' },
  { id: 'time', label: '时间轴' },
  { id: 'num', label: '数据' },
  { id: 'term', label: '术语' },
  { id: 'search', label: '检索' },
]

const KP_LABEL: Record<KeypointType, string> = {
  goal: '目标',
  task: '任务',
  risk: '红线',
  deadline: '时限',
}

const docStore = useDocStore()
const tab = ref<Tab>('key')
const data = ref<ReaderArtifacts | null>(null)
const loading = ref(false)
const error = ref('')

/** 与后端解析用的是同一份段落下标 */
const paragraphs = computed<ParagraphIn[]>(() =>
  docStore.blocks.map((b) => ({ k: b.k, t: blockText(b) })),
)

/* ---------------- 加载 ---------------- */

let timer = 0

function schedule(): void {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void load(), 280)
}

async function load(): Promise<void> {
  if (!paragraphs.value.length) return
  loading.value = true
  error.value = ''
  try {
    const res = await api.reader.artifacts(paragraphs.value, docStore.name || 'doc-001')
    data.value = res
    /* 术语角标由舞台引擎画：只有它知道每个字现在排在哪一页、哪个坐标。
       不打开阅读器也先存着 —— 引擎会留到纸面建好再补画。 */
    window.dispatchEvent(new CustomEvent('xiyue:terms', { detail: res.terms }))
    if (!openNode.value && res.timeline.length) openNode.value = res.timeline[0].key
  } catch (e) {
    error.value = (e as Error).message || '产物服务未响应'
    data.value = null
  } finally {
    loading.value = false
  }
}

/* ---------------- 定位 ---------------- */

/** 点产物 = 「打开阅读器并停在这一句」。不在编排台里就地展开任何东西。 */
function locate(anchor: Anchor | null | undefined): void {
  if (!anchor) return
  window.dispatchEvent(new CustomEvent('xiyue:open-reader', { detail: anchor }))
}

/* ---------------- 时间轴 ---------------- */

const openNode = ref('')

/* ---------------- 术语 ---------------- */

const activeTerm = ref('')

function sourceLabel(src: TermNote['source']): string {
  if (src === 'defined') return '文内定义'
  if (src === 'manual') return '人工录入'
  return '词典释义'
}

/* ---------------- 检索 ---------------- */

const q = ref('')
const scope = ref<'doc' | 'section'>('doc')
const hits = ref<SearchHit[]>([])
const searching = ref(false)
const searchNote = ref('')
const focusP = ref<number | null>(null)
const inputEl = ref<HTMLInputElement | null>(null)

async function runSearch(): Promise<void> {
  const text = q.value.trim()
  if (!text) {
    hits.value = []
    searchNote.value = '输入要查找的文字'
    return
  }
  searching.value = true
  searchNote.value = ''
  try {
    const res = await api.reader.search(
      paragraphs.value,
      text,
      scope.value === 'section' ? 'section' : 'doc',
      scope.value === 'section' ? focusP.value : null,
    )
    hits.value = res.hits
    searchNote.value = res.note || (res.total ? `${res.total} 处命中` : '本文没有找到')
  } catch (e) {
    hits.value = []
    searchNote.value = (e as Error).message
  } finally {
    searching.value = false
  }
}

function pick(next: Tab): void {
  tab.value = next
  if (next === 'search') void nextTick(() => inputEl.value?.focus())
}

/* ---------------- 事件接线 ---------------- */

const onTerm = (e: Event): void => {
  const id = (e as CustomEvent<{ id?: string }>).detail?.id
  if (!id) return
  tab.value = 'term'
  activeTerm.value = id
}

const onFocus = (e: Event): void => {
  focusP.value = (e as CustomEvent<{ p?: number } | null>).detail?.p ?? null
}

/** 引擎那侧可能在挂载前就错过了首次 xiyue:terms：进阅读器时补发一次，
    角标才不会"有时候有、有时候没有"。 */
const onReaderOpen = (): void => {
  if (data.value) {
    window.dispatchEvent(new CustomEvent('xiyue:terms', { detail: data.value.terms }))
  }
}

onMounted(() => {
  if (paragraphs.value.length) void load()
  window.addEventListener('xiyue:term', onTerm)
  window.addEventListener('xiyue:reading-focus', onFocus)
  window.addEventListener('xiyue:reader-open', onReaderOpen)
})

onBeforeUnmount(() => {
  window.clearTimeout(timer)
  window.removeEventListener('xiyue:term', onTerm)
  window.removeEventListener('xiyue:reading-focus', onFocus)
  window.removeEventListener('xiyue:reader-open', onReaderOpen)
})

watch(() => paragraphs.value.length, (n) => {
  if (n) schedule()
})
</script>

<template>
  <div class="art">
    <div class="art-tabs" role="tablist" aria-label="解析产物">
      <button v-for="t in TABS" :key="t.id" type="button" role="tab" :aria-selected="tab === t.id"
        :class="{ on: tab === t.id }" @click="pick(t.id)">{{ t.label }}</button>
    </div>

    <p v-if="loading && !data" class="art-hint">正在解析原文…</p>
    <div v-else-if="error" class="art-err">
      <p>{{ error }}</p>
      <button type="button" @click="load">重试</button>
    </div>

    <template v-else-if="data">
      <p class="art-meta">
        <span>{{ data.stats.chars }} 字</span>
        <span>{{ data.stats.paragraphs }} 段</span>
        <i>规则抽取 · 不调模型</i>
      </p>

      <!-- 要点 -->
      <template v-if="tab === 'key'">
        <section v-if="data.summary.abstract" class="art-abs">
          <h3>摘要 <em>原文摘句</em></h3>
          <p role="button" tabindex="0" @click="locate(data.summary.abstract.anchor)"
            @keydown.enter="locate(data.summary.abstract.anchor)">{{ data.summary.abstract.text }}</p>
        </section>

        <section v-if="data.summary.sections.length" class="art-secs">
          <h3>分节摘要</h3>
          <button v-for="s in data.summary.sections" :key="s.p" type="button" @click="locate(s.anchor)">
            <b>{{ s.title }}</b><span>{{ s.gist }}</span>
          </button>
        </section>

        <section class="art-list">
          <h3>要点 <span>{{ data.keypoints.length }}</span></h3>
          <article v-for="k in data.keypoints" :key="k.id" class="art-kp" :data-t="k.type"
            role="button" tabindex="0" @click="locate(k.anchor)" @keydown.enter="locate(k.anchor)">
            <p>{{ k.text }}</p>
            <footer><i></i><span>{{ KP_LABEL[k.type] }}</span><em>第 {{ k.anchor.p + 1 }} 段</em></footer>
          </article>
        </section>
      </template>

      <!-- 任务 -->
      <template v-else-if="tab === 'task'">
        <section class="art-list">
          <h3>任务清单 <span>{{ data.tasks.length }}</span></h3>
          <p class="art-tip">只收「动作 + 主体 + 时限」三者至少两项的句子。</p>
          <article v-for="t in data.tasks" :key="t.id" class="art-task" role="button" tabindex="0"
            @click="locate(t.anchor)" @keydown.enter="locate(t.anchor)">
            <p>{{ t.task }}</p>
            <div class="art-task-meta">
              <span v-if="t.owner" class="own">{{ t.owner }}</span>
              <span v-else class="none">未写明主体</span>
              <span v-if="t.deadline" class="dl">{{ t.deadline }}</span>
              <span v-else class="none">未写明时限</span>
            </div>
          </article>
        </section>
      </template>

      <!-- 时间轴 -->
      <template v-else-if="tab === 'time'">
        <section class="art-list">
          <h3>时间节点 <span>{{ data.timeline.length }}</span></h3>
          <p class="art-tip">同一天的多处要求合并成一个节点。</p>
          <ol class="art-tl">
            <li v-for="n in data.timeline" :key="n.key" :class="{ open: openNode === n.key }">
              <button type="button" class="art-tl-h" @click="openNode = openNode === n.key ? '' : n.key">
                <i></i><b>{{ n.label }}</b><em>{{ n.items.length }} 条</em>
              </button>
              <div v-if="openNode === n.key" class="art-tl-b">
                <p v-for="it in n.items" :key="it.p" @click="locate(it.anchor)">{{ it.text }}</p>
              </div>
            </li>
          </ol>
        </section>
      </template>

      <!-- 数据 -->
      <template v-else-if="tab === 'num'">
        <section class="art-list">
          <h3>关键数据 <span>{{ data.numbers.length }}</span></h3>
          <p class="art-tip">每个数字都来自原文，点一下跳到它所在的那句话。</p>
          <div class="art-nums">
            <button v-for="n in data.numbers" :key="n.id" type="button" @click="locate(n.anchor)">
              <span><b>{{ n.value }}</b><i>{{ n.unit }}</i></span>
              <em>第 {{ n.anchor.p + 1 }} 段</em>
            </button>
          </div>
        </section>
      </template>

      <!-- 术语 -->
      <template v-else-if="tab === 'term'">
        <section class="art-list">
          <h3>术语注释 <span>{{ data.terms.length }}</span></h3>
          <p class="art-tip">L1 必注（机制/法定概念），L2 建议注。正文首字右上角有蓝点。</p>
          <article v-for="t in data.terms" :key="t.id" :data-term-id="t.id"
            :class="['art-term', { on: activeTerm === t.id }]" role="button" tabindex="0"
            @click="locate(t.anchor)" @keydown.enter="locate(t.anchor)">
            <header>
              <b>{{ t.term }}</b>
              <span class="lv" :data-lv="t.level">{{ t.level }}</span>
              <span class="src">{{ sourceLabel(t.source) }}</span>
            </header>
            <p>{{ t.gloss }}</p>
          </article>
        </section>
      </template>

      <!-- 检索 -->
      <template v-else-if="tab === 'search'">
        <section class="art-list">
          <h3>文内检索</h3>
          <div class="art-search">
            <input ref="inputEl" v-model="q" type="search" placeholder="输入词句，回车检索"
              @keydown.enter.prevent="runSearch" />
            <button type="button" :disabled="searching" @click="runSearch">{{ searching ? '…' : '查找' }}</button>
          </div>
          <div class="art-scope">
            <button type="button" :class="{ on: scope === 'doc' }" @click="scope = 'doc'">全文</button>
            <button type="button" :class="{ on: scope === 'section' }" :disabled="focusP == null"
              :title="focusP == null ? '先在正文点一段，聚焦后再按节检索' : '只在当前节内检索'"
              @click="scope = 'section'">当前节</button>
            <span v-if="scope === 'section' && focusP == null" class="none">未聚焦</span>
          </div>
          <p v-if="searchNote" class="art-tip">{{ searchNote }}</p>
          <button v-for="(h, i) in hits" :key="h.p + '-' + h.start + '-' + i" type="button" class="art-hit"
            @click="locate({ p: h.p, start: h.start, len: h.len, quote: h.quote })">
            <span class="hh"><i>第 {{ h.p + 1 }} 段</i></span>
            <span class="ht">{{ h.before }}<mark>{{ h.quote }}</mark>{{ h.after }}</span>
          </button>
        </section>
      </template>
    </template>
  </div>
</template>
