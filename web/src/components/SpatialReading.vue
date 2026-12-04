<script lang="ts">
export interface ReadingSheet {
  page: number
  sheet: HTMLElement
  reader: boolean
  points: { p: number; top: number; text: string }[]
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { blockText, type GongwenBlock } from '@/lib/gongwen'
import { annoLabel, annoValue, isLive, type AnnoKind } from '@/lib/annotations'
import { useAnnoStore } from '@/stores/anno'
import type { StageBlockRef } from '@/stage/model/typeset'

/**
 * 一张卡片上的一行。
 * 正则派生的字段只有 label / value；手动批注多带 quote + start + annoId ——
 * 前两个用来把批注标回原文那一处，最后一个用来删除。
 */
type Field = {
  kind: AnnoKind
  label: string
  value: string
  quote?: string
  start?: number
  annoId?: string
  /** 手写原文（不截断）：悬停卡要显示完整的一句，卡片上那栏才截断 */
  note?: string
}
type Relation = { p: number; page: number; hits: string[]; snippet: string }

const props = defineProps<{
  blocks: GongwenBlock[]
  layout?: StageBlockRef[]
  paper: ReadingSheet | null
  /** 引擎钉住的段落号。null = 没有聚焦，右栏按整页汇总。 */
  focus?: number | null
  /** 这一节包含的全部段落（点标题时不止一段）；缺省时按 focus 单段处理。 */
  focusRange?: number[] | null
}>()
const emit = defineEmits<{
  locate: [paragraph: number]
  /** annos 里除了锚点，还带上类别与手写内容 —— 纸上的悬停卡要直接读，不再回查存储 */
  mark: [notes: {
    p: number
    terms: string[]
    annos?: { id: string; start: number; len: number; quote: string; kind: AnnoKind; label: string; text: string }[]
  }[]]
}>()

const annoStore = useAnnoStore()

/* ---------------- 时限 / 责任主体：只看原文已有的字，不推断 ---------------- */

/**
 * 机构名会被正则连同前面的谓词一起吃进来：
 *   「档案由属地分局负责维护」→ 抽出「档案由属地分局」
 *   「由市生态环境局负责解释」→ 抽出「由市生态环境局」
 * 机构名本身不会以「由/报/经/向」这类字开头，所以从左侧找第一个停用词，
 * 取它之后的部分。只在除机构后缀（2 字）之外的前缀里找，避免削到名字本体。
 */
const ORG_LEAD = /[由报送经向至到应须请要据按从将把给让使被对的了吗]/
function cutOrgLead(word: string): string {
  const head = word.slice(0, Math.max(0, word.length - 2))
  const hit = ORG_LEAD.exec(head)
  return hit ? word.slice(hit.index + 1) : word
}

const notes = computed(() => {
  const entries = new Map<number, Field[]>()
  /* 手动批注先放：它比正则条目更明确（人点着字标的），不该被后面的自动条目挤掉。
     原文里已经找不到这句话的（换了文档、改了正文）不展示，但存储里保留 ——
     批注是人的痕迹，不该因为我们换了排版就悄悄删掉。 */
  for (const anno of annoStore.list) {
    const block = props.blocks[anno.p]
    if (!block) continue
    if (!isLive(blockText(block), anno)) continue
    const fields = entries.get(anno.p) ?? []
    fields.push({
      kind: anno.kind,
      label: annoLabel(anno.kind),
      value: annoValue(anno),
      quote: anno.quote,
      start: anno.start,
      annoId: anno.id,
      note: anno.text,
    })
    entries.set(anno.p, fields)
  }
  props.blocks.forEach((block, p) => {
    if (block.k !== 'item' && block.k !== 'body') return
    const raw = blockText(block)
    const fields = entries.get(p) ?? []
    for (const match of raw.matchAll(/(?:\d{4}年)?\d{1,2}月\d{1,2}日(?:前|至(?:\d{4}年)?\d{1,2}月\d{1,2}日)|每周[一二三四五六日天]\s*\d{1,2}:\d{2}前/g)) {
      if (!fields.some(field => field.value === match[0])) fields.push({ kind: 'deadline', label: '时限', value: match[0] })
    }
    for (const match of raw.matchAll(/(?:^|[。；：，])([\p{Script=Han}]{2,12}(?:局|分局|政府|办公室)|各单位)(?=负责|组织|统一|完成|应|须|每周)/gu)) {
      const owner = cutOrgLead(match[1])
      if (!fields.some(field => field.value === owner)) fields.push({ kind: 'owner', label: '主体', value: owner })
    }
    if (fields.length) entries.set(p, fields)
  })
  return entries
})

/** 手动批注按"原文那句话"判页，不按卡片文字判：卡片上写的是人话，正文里没有 */
function fieldOnPoint(field: Field, text: string): boolean {
  if (!field.annoId) return text.includes(field.value)
  const quote = field.quote ?? ''
  if (!quote) return false
  return text.includes(quote) || text.includes(quote.slice(0, Math.min(8, quote.length)))
}

// 段落可能跨页，只展示当前页实际排出的字段。
const pageNotes = computed(() => (props.paper?.points ?? []).flatMap(point => {
  const fields = notes.value.get(point.p)?.filter(field => fieldOnPoint(field, point.text))
  return fields?.length ? [{ ...point, fields }] : []
}).sort((a, b) => a.top - b.top))

/** 聚焦的段落集合：点标题时是一整节，点正文时就是那一段 */
const focusSet = computed(() => {
  if (props.focusRange?.length) return new Set(props.focusRange)
  return props.focus == null ? new Set<number>() : new Set([props.focus])
})
const focusing = computed(() => focusSet.value.size > 0)
/** 聚焦的内容是否就在当前这一页（跨页段落可能不在） */
const focusOnPage = computed(() => (props.paper?.points ?? []).some(point => focusSet.value.has(point.p)))
const focusedNotes = computed(() => pageNotes.value.filter(note => focusSet.value.has(note.p)))
/** 聚焦时其余批注收成短标记，仍然可点 —— 它们是本页其它段落的责任/时限 */
const otherNotes = computed(() => (focusing.value ? pageNotes.value.filter(note => !focusSet.value.has(note.p)) : []))
/** 纸面上真正展开的卡片 */
const shownNotes = computed(() => (focusing.value ? focusedNotes.value : pageNotes.value))

// 先顺着原文锚点排卡，再从页底回推。引线保留锚点，卡片让位时也不会指向别段。
const placedNotes = computed(() => {
  const pageHeight = props.paper?.sheet.offsetHeight ?? 0
  const result: { p: number; fields: Field[]; anchor: number; y: number; height: number }[] = []
  let bottom = 4
  for (const note of shownNotes.value) {
    /* 手动批注全展开（最多 3 条），再各补一条自动抓到的时限 / 主体。
       上限是为了纸边卡片不盖住正文：一张卡最多 5 行、90px。 */
    const mine = note.fields.filter(field => field.annoId).slice(0, 3)
    const deadline = note.fields.find(field => !field.annoId && field.kind === 'deadline')
    const owner = note.fields.find(field => !field.annoId && field.kind === 'owner')
    const fields = [...mine, deadline, owner].filter((field): field is Field => !!field)
    const height = 12 + fields.length * 18
    const anchor = note.top + 7
    const y = Math.max(bottom, anchor - height / 2)
    result.push({ p: note.p, fields, anchor, y, height })
    bottom = y + height + 7
  }
  let ceiling = pageHeight - 4
  for (let i = result.length - 1; i >= 0; i--) {
    const card = result[i]
    card.y = Math.max(4, Math.min(card.y, ceiling - card.height))
    ceiling = card.y - 7
  }
  return result
})

const chapters = computed(() => {
  const byParagraph = new Map(props.layout?.map(block => [block.p, block.page]))
  const headings = props.blocks.flatMap((block, p) =>
    block.k === 'h2' && byParagraph.has(p)
      ? [{ p, page: byParagraph.get(p)!, label: blockText(block) }]
      : [],
  )
  if (headings.length) return headings
  const pages = new Set<number>()
  return (props.layout ?? []).flatMap(({ p, page }) => {
    if (pages.has(page)) return []
    pages.add(page)
    return [{ p, page, label: '第 ' + (page + 1) + ' 页' }]
  })
})

const selectedChapter = ref<number>()
const currentChapter = computed(() => {
  const page = props.paper?.page
  if (page == null) return selectedChapter.value
  // 同一页有多个章节时保留用户选中的章节；翻页后再按页反查。
  if (chapters.value.some(chapter => chapter.p === selectedChapter.value && chapter.page === page)) return selectedChapter.value
  return chapters.value.find(chapter => chapter.page === page)?.p
    ?? [...chapters.value].reverse().find(chapter => chapter.page < page)?.p
})

/**
 * 跳段并交还焦点。
 * 目录 / 批注 / 关联条目都是 <button>，点完浏览器会把焦点留在按钮上；
 * 而全项目有一条"焦点在控件上时键归控件"的规则（lib/keys），于是点完目录再按
 * Esc 会被当成"控件里的取消"，退不出聚焦。点完就把焦点还给页面。
 */
function jumpTo(p: number, e?: Event): void {
  emit('locate', p)
  const el = (e as MouseEvent | undefined)?.currentTarget as HTMLElement | undefined
  el?.blur()
}

function goTo(p: number, e?: Event): void {
  selectedChapter.value = p
  jumpTo(p, e)
}

/* ---------------- 关联原文：同一份文件里还提到同一机构 / 同一文号的段落 ----------------
   只做文内关联：公文里「某局负责」往往在好几段重复出现，读到一处想核另一处，
   靠人眼翻页最费时间。不做外部知识、不调模型 —— 关联的每一条都是原文里真有的字。 */
const ENTITY_RES = [
  /[\p{Script=Han}]{2,10}(?:分局|局|办公室|委员会|指挥部|人民政府)/gu,
  /[\p{Script=Han}]{2,8}〔\d{4}〕\d{1,3}号/gu,
]
/** 「本局 / 该办 / 各单位」是回指，不是可用于关联的实体名 */
const ANAPHORA = /^(本|该|各|上|下|我|贵)/
/** 正则会把前面的动词一起吃进来（"报市水源地保护办公室"），逐字剥掉左侧的谓词 */
const LEAD_STOP = new Set(['报', '送', '前', '后', '由', '经', '向', '至', '到', '在', '与', '和', '及', '请', '要', '须', '应', '对', '为', '的', '了', '是', '有', '并', '即', '均', '按', '据', '从', '将', '把', '于', '给', '让', '使', '被', '同', '随'])

function trimLead(word: string): string {
  let out = word
  while (out.length > 3 && LEAD_STOP.has(out[0])) out = out.slice(1)
  return out
}

function entitiesOf(text: string): string[] {
  const out: string[] = []
  for (const re of ENTITY_RES) {
    for (const match of text.matchAll(re)) {
      const word = trimLead(match[0])
      if (ANAPHORA.test(word)) continue
      if (!out.includes(word)) out.push(word)
    }
  }
  return out
}

const paraEntities = computed(() => {
  const map = new Map<number, string[]>()
  props.blocks.forEach((block, p) => {
    const words = entitiesOf(blockText(block))
    if (words.length) map.set(p, words)
  })
  return map
})

const relations = computed<Relation[]>(() => {
  if (!focusSet.value.size) return []
  const mine = new Set([...focusSet.value].flatMap(p => paraEntities.value.get(p) ?? []))
  if (!mine.size) return []
  const pageOf = new Map(props.layout?.map(block => [block.p, block.page]))
  const out: Relation[] = []
  paraEntities.value.forEach((words, p) => {
    if (focusSet.value.has(p)) return
    const hits = words.filter(word => mine.has(word))
    if (!hits.length) return
    const page = pageOf.get(p)
    if (page == null) return
    const text = blockText(props.blocks[p]).replace(/\s+/g, ' ').trim()
    out.push({ p, page, hits, snippet: text.length > 52 ? text.slice(0, 52) + '…' : text })
  })
  // 命中多的在前；同样多时同页的在先 —— 就在眼前的比要翻页的更该先看。
  return out
    .sort((a, b) => (b.hits.length - a.hits.length) || (a.page - b.page))
    .slice(0, 6)
})

function dropAnno(id: string, e: Event): void {
  // 卡片本身可能带跳转/悬停行为，删除只做删除
  e.preventDefault()
  e.stopPropagation()
  annoStore.remove(id)
}

/**
 * 纸面高亮。
 *
 * terms 仍按「当前展开的那几张卡」给（保住聚焦时只亮当前段的行为）；
 * 手动批注则按整页给 —— 它落在纸上的是"我把这句标出来了"，
 * 不该因为此刻聚焦在别的段就消失。偏移一并带上，同段重复句才不会标错位置。
 */
watch(shownNotes, (entries) => {
  const onPage = new Set((props.paper?.points ?? []).map(point => point.p))
  /* 阅读器里给**整份文档**的批注，不只当前页：
     双页模式并排两页都是正在读的纸，只画当前页会出现"左页有记号、右页没有"，
     再往后翻记号又整片消失。舞台态仍然只画当前页 —— 那里纸只有一张。 */
  const all = !!props.paper?.reader
  const annosByP = new Map<number, { id: string; start: number; len: number; quote: string; kind: AnnoKind; label: string; text: string }[]>()
  notes.value.forEach((fields, p) => {
    if (!all && !onPage.has(p)) return
    const annos = fields
      .filter(field => !!field.annoId && !!field.quote)
      .map(field => ({
        id: field.annoId!,
        start: field.start ?? -1,
        len: field.quote!.length,
        quote: field.quote!,
        kind: field.kind,
        label: field.label,
        text: field.note ?? '',
      }))
    if (annos.length) annosByP.set(p, annos)
  })
  const seen = new Set<number>()
  const out = entries.map(note => {
    seen.add(note.p)
    return {
      p: note.p,
      terms: note.fields.filter(field => !field.annoId).map(field => field.value),
      annos: annosByP.get(note.p) ?? [],
    }
  })
  annosByP.forEach((annos, p) => {
    if (!seen.has(p)) out.push({ p, terms: [], annos })
  })
  emit('mark', out)
}, { immediate: true, flush: 'post' })
</script>

<template>
  <Teleport to="#rcontents" :disabled="!paper?.reader">
    <nav v-if="chapters.length" class="reading-directory" :class="{ 'in-reader': paper?.reader }" aria-label="公文目录">
      <h2>目录</h2>
      <ol>
        <li v-for="chapter in chapters" :key="chapter.p">
          <button type="button" :aria-current="chapter.p === currentChapter ? 'location' : undefined"
            @click="goTo(chapter.p, $event)">{{ chapter.label }}</button>
        </li>
      </ol>
    </nav>
  </Teleport>

  <Teleport v-if="paper && !paper.reader && paper.sheet.parentElement" :to="paper.sheet.parentElement">
    <div v-if="placedNotes.length || otherNotes.length" class="page-annotations" aria-label="本页批注">
      <svg class="annotation-links" aria-hidden="true">
        <path v-for="note in placedNotes" :key="note.p" pathLength="1"
          :d="'M 0 ' + note.anchor + ' C 9 ' + note.anchor + ', 14 ' + (note.y + note.height / 2) + ', 24 ' + (note.y + note.height / 2)" />
      </svg>
      <!-- 聚焦时其余段落只留一道短线，不占纸边：它们还在，但不再抢当前段的位置 -->
      <i v-for="note in otherNotes" :key="'dot-' + note.p" class="annotation-dot"
        :style="{ top: note.top + 7 + 'px' }" :title="note.fields.map(f => f.label + ' ' + f.value).join(' · ')"></i>
      <dl v-for="(note, i) in placedNotes" :key="paper.page + '-' + note.p" class="annotation-card"
        :style="{ top: note.y + 'px', height: note.height + 'px', '--delay': Math.min(i, 5) * 45 + 'ms' }">
        <div v-for="field in note.fields" :key="field.annoId || field.kind" :data-kind="field.kind"
          :class="{ 'anno-row': !!field.annoId }">
          <dt>{{ field.label }}</dt><dd :title="field.quote || field.value">{{ field.value }}</dd>
          <!-- 纸边卡片本身 pointer-events:none（否则会挡住正文悬停），删除键单独放开点击 -->
          <button v-if="field.annoId" type="button" class="anno-x" aria-label="删除这条批注"
            title="删除这条批注" @click="dropAnno(field.annoId, $event)">✕</button>
        </div>
      </dl>
    </div>
  </Teleport>

  <Teleport v-if="paper?.reader" to="#rnotes">
    <div class="reader-annotations">
      <h2 v-if="!focusing">本页批注 <span>第 {{ paper.page + 1 }} 页</span></h2>
      <h2 v-else>{{ focusSet.size > 1 ? '本节批注' : '当前段批注' }} <span>第 {{ paper.page + 1 }} 页</span></h2>

      <template v-if="!focusing">
        <dl v-for="note in pageNotes" :key="paper.page + '-' + note.p" class="reader-annotation">
          <div v-for="field in note.fields" :key="field.annoId || field.label + field.value" :data-kind="field.kind"
            :class="{ 'anno-row': !!field.annoId }">
            <dt>{{ field.label }}</dt><dd>{{ field.value }}</dd>
            <button v-if="field.annoId" type="button" class="anno-x" aria-label="删除这条批注"
              title="删除这条批注" @click="dropAnno(field.annoId, $event)">✕</button>
          </div>
        </dl>
        <p v-if="!pageNotes.length">本页暂无责任与时限批注。</p>
      </template>

      <template v-else>
        <dl v-for="note in focusedNotes" :key="'f-' + note.p" class="reader-annotation focused">
          <div v-for="field in note.fields" :key="field.annoId || field.label + field.value" :data-kind="field.kind"
            :class="{ 'anno-row': !!field.annoId }">
            <dt>{{ field.label }}</dt><dd>{{ field.value }}</dd>
            <button v-if="field.annoId" type="button" class="anno-x" aria-label="删除这条批注"
              title="删除这条批注" @click="dropAnno(field.annoId, $event)">✕</button>
          </div>
        </dl>
        <p v-if="!focusedNotes.length">{{ focusOnPage ? '本节无时限与责任字段。' : '当前段不在本页。' }}</p>

        <div v-if="otherNotes.length" class="reader-others">
          <h3>本页其他 <span>{{ otherNotes.length }}</span></h3>
          <button v-for="note in otherNotes" :key="'o-' + note.p" type="button" class="reader-other"
            @click="jumpTo(note.p, $event)">
            <span class="ro-p">第 {{ note.p + 1 }} 段</span>
            <span class="ro-t">{{ note.fields.map(f => f.value).join(' · ') }}</span>
          </button>
        </div>
      </template>

      <p class="anno-hint">在纸上拖选一句 → 选「时限 / 主体 / 风险 / 备注」，就能加自己的批注。</p>
    </div>

    <section v-if="relations.length" class="reader-relations" aria-label="关联原文">
      <h2>关联原文 <span>{{ relations.length }} 处</span></h2>
      <button v-for="rel in relations" :key="'rel-' + rel.p" type="button" class="reader-relation"
        @click="jumpTo(rel.p, $event)">
        <span class="rr-top"><b>{{ rel.hits.join(' · ') }}</b><i>第 {{ rel.p + 1 }} 段</i></span>
        <span class="rr-text">{{ rel.snippet }}</span>
      </button>
    </section>
  </Teleport>
</template>

<style scoped src="./spatial-reading.css"></style>
