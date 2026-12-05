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
  NumberCategory,
  ParagraphIn,
  ReaderArtifacts,
  SearchHit,
  TermNote,
} from '@/api/types'
import { blockText } from '@/lib/gongwen'
import { exportXlsx } from '@/lib/exportExcel'
import { useDocStore } from '@/stores/doc'
import EChartBox from '@/components/EChartBox.vue'

defineOptions({ name: 'ArtifactsPane' })

type Tab = 'key' | 'task' | 'time' | 'num' | 'term' | 'search'

const TABS: { id: Tab; label: string }[] = [
  { id: 'key', label: '要点' },
  { id: 'task', label: '任务' },
  { id: 'time', label: '时间轴' },
  { id: 'num', label: '指标' },
  { id: 'term', label: '释义' },
  { id: 'search', label: '检索' },
]

const NUM_CAT_LABEL: Record<NumberCategory, string> = {
  redline: '约束红线',
  workload: '规模体量',
  duration: '时限频次',
  budget: '经费预算',
}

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

/* ---------------- 加载与本地缓存 ---------------- */

const CACHE_KEY = 'xiyue.artifacts.v1'
let loadedSig = ''
let timer = 0

function docSig(): string {
  const list = paragraphs.value
  if (!list.length) return ''
  return `${list.length}:${list[0].t.slice(0, 32)}:${list[list.length - 1].t.slice(0, 24)}`
}

function readCache(sig: string): ReaderArtifacts | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { sig?: string; res?: ReaderArtifacts }
    if (parsed?.sig === sig && parsed.res?.ok) return parsed.res
  } catch {
    // 坏缓存直接忽略
  }
  return null
}

function writeCache(sig: string, res: ReaderArtifacts): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ sig, res }))
  } catch {
    // 忽略配额限制
  }
}

function applyResult(sig: string, res: ReaderArtifacts): void {
  loadedSig = sig
  data.value = res
  /* 术语角标由舞台引擎画：只有它知道每个字现在排在哪一页、哪个坐标。
     放进 nextTick 确保父级 StageView 已注册 xiyue:terms 监听（缓存命中时同步执行会早于父级 onMounted）。 */
  void nextTick(() => {
    window.dispatchEvent(new CustomEvent('xiyue:terms', { detail: res.terms }))
  })
  if (!openNode.value && res.timeline.length) openNode.value = res.timeline[0].key
}

function schedule(): void {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void load(false), 280)
}

async function load(force = false): Promise<void> {
  if (!paragraphs.value.length) return
  const sig = docSig()
  if (!force) {
    if (data.value && loadedSig === sig) return
    const cached = readCache(sig)
    if (cached) {
      applyResult(sig, cached)
      return
    }
  }
  loading.value = true
  error.value = ''
  try {
    const res = await api.reader.artifacts(paragraphs.value, docStore.name || 'doc-001')
    applyResult(sig, res)
    writeCache(sig, res)
  } catch (e) {
    error.value = (e as Error).message || '产物服务未响应'
    data.value = null
  } finally {
    loading.value = false
  }
}

/* ---------------- 定位 ---------------- */

/** 点产物 = 「在当前演示文稿中定位并高亮该句」（不打开全屏原文阅读器）。 */
function locate(anchor: Anchor | null | undefined): void {
  if (!anchor) return
  window.dispatchEvent(new CustomEvent('xiyue:locate', { detail: anchor }))
}

function exportTasksExcel(): void {
  const list = data.value?.tasks
  if (!list?.length) return
  const rows: Array<Array<string | number>> = [
    ['序号', '任务事项', '责任主体', '完成时限', '原文段落', '原文依据'],
    ...list.map((t, idx) => [
      idx + 1,
      t.task,
      t.owner || '未写明',
      t.deadline || '未写明',
      `第 ${t.anchor.p + 1} 段`,
      t.anchor.quote,
    ]),
  ]
  const base = (docStore.name || '公文').replace(/[\\/:*?"<>|]/g, '_')
  exportXlsx(`${base}-任务清单.xlsx`, '任务清单', rows, [8, 44, 18, 16, 12, 46])
}

function exportNumbersExcel(): void {
  const list = data.value?.numbers
  if (!list?.length) return
  const rows: Array<Array<string | number>> = [
    ['序号', '指标名称', '数值', '单位', '类别', '原文段落', '原文语境'],
    ...list.map((n, idx) => [
      idx + 1,
      n.metric || n.raw,
      n.value,
      n.unit,
      n.category ? NUM_CAT_LABEL[n.category] : '量化指标',
      `第 ${n.anchor.p + 1} 段`,
      n.context || n.anchor.quote,
    ]),
  ]
  const base = (docStore.name || '公文').replace(/[\\/:*?"<>|]/g, '_')
  exportXlsx(`${base}-指标台账.xlsx`, '指标台账', rows, [8, 24, 12, 10, 14, 12, 52])
}

const numCat = ref<'all' | NumberCategory>('all')
const filteredNumbers = computed(() => {
  const list = data.value?.numbers ?? []
  if (numCat.value === 'all') return list
  return list.filter((n) => n.category === numCat.value)
})
const numCats = computed(() => {
  const set = new Set<NumberCategory>()
  for (const n of data.value?.numbers ?? []) {
    if (n.category) set.add(n.category)
  }
  return Array.from(set)
})

/* ---------------- 时间轴 ---------------- */

const openNode = ref('')

/* ---------------- 术语 ---------------- */

const activeTerm = ref('')

function sourceLabel(src: TermNote['source']): string {
  if (src === 'defined') return '原文定义'
  if (src === 'llm') return '语境释义'
  if (src === 'manual') return '人工标注'
  return '词典'
}

function openPolicy(t: TermNote): void {
  window.dispatchEvent(new CustomEvent('xiyue:policy', { detail: { term: t.term, policySource: t.policySource || '' } }))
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
      <button type="button" @click="load(true)">重试</button>
    </div>

    <template v-else-if="data">
      <p class="art-meta">
        <span>{{ data.stats.chars }} 字</span>
        <span>{{ data.stats.paragraphs }} 段</span>
        <i>点按条目可定位文稿</i>
        <button type="button" class="art-re" :disabled="loading" title="重新解析文稿产物" @click="load(true)">
          {{ loading ? '…' : '↻' }}
        </button>
      </p>

      <!-- 要点 -->
      <template v-if="tab === 'key'">
        <section v-if="data.meta && (data.meta.docType || data.meta.issuer || data.meta.date)" class="art-docmeta">
          <button v-if="data.meta.docType" type="button" @click="locate(data.meta.anchors?.title)">
            <em>文种</em><b>{{ data.meta.docType }}</b>
          </button>
          <button v-if="data.meta.docNumber" type="button" @click="locate(data.meta.anchors?.docNumber)">
            <em>文号</em><b>{{ data.meta.docNumber }}</b>
          </button>
          <button v-if="data.meta.issuer" type="button" @click="locate(data.meta.anchors?.issuer)">
            <em>发文</em><b>{{ data.meta.issuer }}</b>
          </button>
          <button v-if="data.meta.date" type="button" @click="locate(data.meta.anchors?.date)">
            <em>日期</em><b>{{ data.meta.date }}</b>
          </button>
        </section>

        <section v-if="data.summary.abstract" class="art-abs">
          <h3>核心摘要</h3>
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

        <section v-if="data.risks?.length" class="art-list">
          <h3>红线与问责 <span>{{ data.risks.length }}</span></h3>
          <article v-for="r in data.risks" :key="r.id" class="art-kp" data-t="risk"
            role="button" tabindex="0" @click="locate(r.anchor)" @keydown.enter="locate(r.anchor)">
            <p>{{ r.text }}</p>
            <footer><i></i><span>{{ r.keyword }}</span><em>第 {{ r.anchor.p + 1 }} 段</em></footer>
          </article>
        </section>

        <section v-if="data.citations?.length" class="art-list">
          <h3>法规与依据 <span>{{ data.citations.length }}</span></h3>
          <div class="art-cites">
            <button v-for="c in data.citations" :key="c.id" type="button" @click="locate(c.anchor)">
              <b>{{ c.kind === 'law' ? `《${c.title}》` : c.title }}</b>
              <em>第 {{ c.anchor.p + 1 }} 段</em>
            </button>
          </div>
        </section>
      </template>

      <!-- 任务 -->
      <template v-else-if="tab === 'task'">
        <section class="art-list">
          <div class="art-hd-row">
            <h3>任务清单 <span>{{ data.tasks.length }}</span></h3>
            <button v-if="data.tasks.length" type="button" class="art-exp" @click="exportTasksExcel">
              导出 Excel
            </button>
          </div>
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

      <!-- 指标台账与图表 -->
      <template v-else-if="tab === 'num'">
        <section v-if="data.charts?.length" class="art-list">
          <h3>分析图表 <span>{{ data.charts.length }}</span></h3>
          <div class="art-charts">
            <EChartBox v-for="c in data.charts" :key="c.id" :spec="c" @pick="locate" />
          </div>
        </section>
        <section class="art-list">
          <div class="art-hd-row">
            <h3>指标台账 <span>{{ filteredNumbers.length }}</span></h3>
            <button v-if="data.numbers.length" type="button" class="art-exp" @click="exportNumbersExcel">
              导出 Excel
            </button>
          </div>
          <div v-if="numCats.length > 1" class="art-scope">
            <button type="button" :class="{ on: numCat === 'all' }" @click="numCat = 'all'">全部</button>
            <button v-for="c in numCats" :key="c" type="button" :class="{ on: numCat === c }" @click="numCat = c">
              {{ NUM_CAT_LABEL[c] }}
            </button>
          </div>
          <article v-for="n in filteredNumbers" :key="n.id" class="art-num-card" role="button" tabindex="0"
            @click="locate(n.anchor)" @keydown.enter="locate(n.anchor)">
            <div class="art-num-top">
              <b>{{ n.metric || n.raw }}</b>
              <span class="art-num-val">{{ n.value }}<i>{{ n.unit }}</i></span>
            </div>
            <p v-if="n.context" class="art-num-ctx">{{ n.context }}</p>
            <div class="art-num-ft">
              <span v-if="n.category" class="art-num-tag" :data-cat="n.category">{{ NUM_CAT_LABEL[n.category] }}</span>
              <em>第 {{ n.anchor.p + 1 }} 段</em>
            </div>
          </article>
        </section>
      </template>

      <!-- 政策释义 -->
      <template v-else-if="tab === 'term'">
        <section class="art-list">
          <h3>政策与专名释义 <span>{{ data.terms.length }}</span></h3>
          <p class="art-tip">点击词条可定位文稿标注处。</p>
          <article v-for="t in data.terms" :key="t.id" :data-term-id="t.id"
            :class="['art-term', { on: activeTerm === t.id }]" role="button" tabindex="0"
            @click="locate(t.anchor)" @keydown.enter="locate(t.anchor)">
            <header>
              <b>{{ t.term }}</b>
              <span class="lv" :data-lv="t.level">{{ t.level === 'L1' ? '政策机制' : '业务专名' }}</span>
              <span class="src">{{ sourceLabel(t.source) }}</span>
            </header>
            <p>{{ t.gloss }}</p>
            <div v-if="t.policySource" class="art-term-src">
              <span>依据：{{ t.policySource }}</span>
              <button type="button" class="art-pol-btn" @click.stop="openPolicy(t)">查看原文件 ↗</button>
            </div>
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
