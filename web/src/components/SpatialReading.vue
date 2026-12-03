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
import type { StageBlockRef } from '@/stage/model/typeset'

type Field = { kind: 'deadline' | 'owner'; label: string; value: string }
const props = defineProps<{
  blocks: GongwenBlock[]
  layout?: StageBlockRef[]
  paper: ReadingSheet | null
}>()
const emit = defineEmits<{
  locate: [paragraph: number]
  mark: [notes: { p: number; terms: string[] }[]]
}>()

const notes = computed(() => {
  const entries = new Map<number, Field[]>()
  props.blocks.forEach((block, p) => {
    if (block.k !== 'item' && block.k !== 'body') return
    const raw = blockText(block)
    const fields: Field[] = []
    for (const match of raw.matchAll(/(?:\d{4}年)?\d{1,2}月\d{1,2}日(?:前|至(?:\d{4}年)?\d{1,2}月\d{1,2}日)|每周[一二三四五六日天]\s*\d{1,2}:\d{2}前/g)) {
      if (!fields.some(field => field.value === match[0])) fields.push({ kind: 'deadline', label: '时限', value: match[0] })
    }
    for (const match of raw.matchAll(/(?:^|[。；：，])([\p{Script=Han}]{2,12}(?:局|分局|政府|办公室)|各单位)(?=负责|组织|统一|完成|应|须|每周)/gu)) {
      if (!fields.some(field => field.value === match[1])) fields.push({ kind: 'owner', label: '主体', value: match[1] })
    }
    if (fields.length) entries.set(p, fields)
  })
  return entries
})

// 段落可能跨页，只展示当前页实际排出的字段。
const visibleNotes = computed(() => (props.paper?.points ?? []).flatMap(point => {
  const fields = notes.value.get(point.p)?.filter(field => point.text.includes(field.value))
  return fields?.length ? [{ ...point, fields }] : []
}).sort((a, b) => a.top - b.top))

// 先顺着原文锚点排卡，再从页底回推。引线保留锚点，卡片让位时也不会指向别段。
const placedNotes = computed(() => {
  const pageHeight = props.paper?.sheet.offsetHeight ?? 0
  const result: { p: number; fields: Field[]; anchor: number; y: number; height: number }[] = []
  let bottom = 4
  for (const note of visibleNotes.value) {
    const fields = [note.fields.find(field => field.kind === 'deadline'), note.fields.find(field => field.kind === 'owner')]
      .filter((field): field is Field => !!field)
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

function goTo(p: number): void {
  selectedChapter.value = p
  emit('locate', p)
}

watch(visibleNotes, (entries) => {
  emit('mark', entries.map(note => ({ p: note.p, terms: note.fields.map(field => field.value) })))
}, { immediate: true, flush: 'post' })
</script>

<template>
  <Teleport to="#rcontents" :disabled="!paper?.reader">
    <nav v-if="chapters.length" class="reading-directory" :class="{ 'in-reader': paper?.reader }" aria-label="公文目录">
      <h2>目录</h2>
      <ol>
        <li v-for="chapter in chapters" :key="chapter.p">
          <button type="button" :aria-current="chapter.p === currentChapter ? 'location' : undefined"
            @click="goTo(chapter.p)">{{ chapter.label }}</button>
        </li>
      </ol>
    </nav>
  </Teleport>

  <Teleport v-if="paper && !paper.reader && paper.sheet.parentElement" :to="paper.sheet.parentElement">
    <div v-if="placedNotes.length" class="page-annotations" aria-label="本页批注">
      <svg class="annotation-links" aria-hidden="true">
        <path v-for="note in placedNotes" :key="note.p" pathLength="1"
          :d="'M 0 ' + note.anchor + ' C 9 ' + note.anchor + ', 14 ' + (note.y + note.height / 2) + ', 24 ' + (note.y + note.height / 2)" />
      </svg>
      <dl v-for="(note, i) in placedNotes" :key="paper.page + '-' + note.p" class="annotation-card"
        :style="{ top: note.y + 'px', height: note.height + 'px', '--delay': Math.min(i, 5) * 45 + 'ms' }">
        <div v-for="field in note.fields" :key="field.kind" :data-kind="field.kind">
          <dt>{{ field.label }}</dt><dd :title="field.value">{{ field.value }}</dd>
        </div>
      </dl>
    </div>
  </Teleport>

  <Teleport v-if="paper?.reader" to="#rnotes">
    <div class="reader-annotations">
      <h2>本页批注 <span>第 {{ paper.page + 1 }} 页</span></h2>
      <dl v-for="note in visibleNotes" :key="paper.page + '-' + note.p" class="reader-annotation">
        <div v-for="field in note.fields" :key="field.label + field.value" :data-kind="field.kind">
          <dt>{{ field.label }}</dt><dd>{{ field.value }}</dd>
        </div>
      </dl>
      <p v-if="!visibleNotes.length">本页暂无责任与时限批注。</p>
    </div>
  </Teleport>
</template>

<style scoped src="./spatial-reading.css"></style>
