<script lang="ts">
export interface ReadingSheet {
  page: number
  sheet: HTMLElement
  points: { p: number; top: number }[]
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { blockText, type GongwenBlock } from '@/lib/gongwen'
import type { StageBlockRef } from '@/stage/model/typeset'

const props = defineProps<{
  mode: 'section' | 'tour' | null
  blocks: GongwenBlock[]
  layout?: StageBlockRef[]
  paper: ReadingSheet | null
}>()
const emit = defineEmits<{
  locate: [paragraph: number]
  mark: [paragraph: number, terms: string[]]
}>()

const notes = computed(() => {
  const entries = new Map<number, { label: string; value: string }[]>()
  props.blocks.forEach((block, p) => {
    if (block.k !== 'item' && block.k !== 'body') return
    const raw = blockText(block)
    const fields: { label: string; value: string }[] = []
    for (const match of raw.matchAll(/(?:\d{4}年)?\d{1,2}月\d{1,2}日(?:前|至(?:\d{4}年)?\d{1,2}月\d{1,2}日)|每周[一二三四五六日天]\s*\d{1,2}:\d{2}前/g)) {
      fields.push({ label: '原文时限', value: match[0] })
    }
    for (const match of raw.matchAll(/(?:^|[。；：，])([\p{Script=Han}]{2,12}(?:局|分局|政府|办公室)|各单位)(?=负责|组织|统一|完成|应|须|每周)/gu)) {
      fields.push({ label: '原文主体', value: match[1] })
    }
    if (fields.length) entries.set(p, fields.slice(0, 4))
  })
  return entries
})

const markers = computed(() => (props.paper?.points ?? [])
  .filter(point => notes.value.has(point.p))
  .sort((a, b) => a.top - b.top))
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
const selected = ref<number>()
const card = ref<HTMLElement>()
const marker = ref<HTMLElement>()
const cardPosition = ref({ x: 0, y: 0, side: 'below' })
const fields = computed(() => selected.value == null ? [] : notes.value.get(selected.value) ?? [])
let frame = 0

function closeNote(restoreFocus = false): void {
  if (selected.value == null) return
  if (restoreFocus) marker.value?.focus({ preventScroll: true })
  selected.value = undefined
  marker.value = undefined
  emit('mark', -1, [])
  cancelAnimationFrame(frame)
}

function positionCard(): void {
  const paper = props.paper?.sheet.getBoundingClientRect()
  const anchor = marker.value?.getBoundingClientRect()
  if (!paper || !anchor || selected.value == null) return
  const width = card.value?.offsetWidth ?? 220
  const height = card.value?.offsetHeight ?? 120
  const rail = document.body.classList.contains('panel-open') ? document.querySelector('.panel') : null
  const stageRight = Math.max(width + 24, Math.min(innerWidth, rail?.getBoundingClientRect().left ?? innerWidth))
  const right = paper.right + 14
  const left = paper.left - width - 14
  let next: typeof cardPosition.value
  if (right + width <= stageRight - 12 || left >= 12) {
    const y = Math.max(118, Math.min(anchor.top - 8, innerHeight - height - 56))
    next = right + width <= stageRight - 12 ? { x: right, y, side: 'right' } : { x: left, y, side: 'left' }
  } else {
    const x = Math.max(12, Math.min(anchor.right - width, stageRight - width - 12))
    const y = Math.max(118, Math.min(anchor.bottom + 8, innerHeight - height - 56))
    next = { x, y, side: 'below' }
  }
  const current = cardPosition.value
  if (next.side !== current.side || Math.abs(next.x - current.x) > .5 || Math.abs(next.y - current.y) > .5) cardPosition.value = next
  frame = requestAnimationFrame(positionCard)
}

async function toggleNote(p: number, event: MouseEvent): Promise<void> {
  const trigger = event.currentTarget as HTMLElement
  if (selected.value === p) {
    closeNote()
    return
  }
  closeNote()
  selected.value = p
  marker.value = trigger
  emit('mark', p, fields.value.map(field => field.value))
  await nextTick()
  if (selected.value === p) positionCard()
}

function onOutside(event: PointerEvent): void {
  if (event.target instanceof Element && event.target.closest('.reading-marker,.reading-note')) return
  closeNote()
}

function onKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || selected.value == null) return
  event.stopImmediatePropagation()
  closeNote(true)
}

watch([() => props.mode, () => props.paper], ([mode, paper]) => {
  closeNote()
  if (mode !== 'tour' || !paper) return
  const current = chapters.value.find(chapter => chapter.p === selectedChapter.value)
  if (current?.page === paper.page) return
  selectedChapter.value = chapters.value.find(chapter => chapter.page === paper.page)?.p
    ?? [...chapters.value].reverse().find(chapter => chapter.page < paper.page)?.p
    ?? chapters.value[0]?.p
})

watch(() => props.mode, (mode) => {
  if (mode === 'section') {
    window.addEventListener('pointerdown', onOutside)
    window.addEventListener('keydown', onKey, true)
  } else {
    window.removeEventListener('pointerdown', onOutside)
    window.removeEventListener('keydown', onKey, true)
  }
})
onBeforeUnmount(() => {
  closeNote()
  window.removeEventListener('pointerdown', onOutside)
  window.removeEventListener('keydown', onKey, true)
})

const chapterIndex = computed(() => chapters.value.findIndex(chapter => chapter.p === selectedChapter.value))
function goTo(p: number): void {
  selectedChapter.value = p
  emit('locate', p)
}
function step(delta: number): void {
  const chapter = chapters.value[chapterIndex.value + delta]
  if (chapter) goTo(chapter.p)
}
</script>

<template>
  <div v-if="mode === 'tour' && chapters.length" class="paper-navigation" aria-label="在原文中切换章节">
    <button type="button" aria-label="上一章" :disabled="chapterIndex <= 0" @click="step(-1)">←</button>
    <select aria-label="跳到原文章节" :value="selectedChapter"
      @change="goTo(Number(($event.target as HTMLSelectElement).value))">
      <option v-for="chapter in chapters" :key="chapter.p" :value="chapter.p">{{ chapter.label }}</option>
    </select>
    <button type="button" aria-label="下一章" :disabled="chapterIndex >= chapters.length - 1" @click="step(1)">→</button>
  </div>
  <p v-if="mode === 'section' && paper && !markers.length" class="paper-navigation reading-empty">本页暂无可展开的责任或时限</p>
  <Teleport v-if="mode === 'section' && paper" :to="paper.sheet">
    <button v-for="entry in markers" :key="entry.p" type="button" class="reading-marker"
      :style="{ top: entry.top + 'px' }" :aria-expanded="selected === entry.p"
      :aria-label="'展开第 ' + (entry.p + 1) + ' 段的页边批注'"
      @click.stop="toggleNote(entry.p, $event)">批注</button>
  </Teleport>
  <aside v-if="mode === 'section' && selected != null" ref="card" class="reading-note" :data-side="cardPosition.side"
    aria-label="页边批注" :style="{ left: cardPosition.x + 'px', top: cardPosition.y + 'px' }">
    <div class="reading-note-head">
      <strong>本段要点</strong>
      <button type="button" aria-label="收起页边批注" @click="closeNote(true)">×</button>
    </div>
    <dl>
      <template v-for="field in fields" :key="field.label + field.value">
        <dt>{{ field.label }}</dt><dd>{{ field.value }}</dd>
      </template>
    </dl>
  </aside>
</template>

<style scoped src="./spatial-reading.css"></style>
