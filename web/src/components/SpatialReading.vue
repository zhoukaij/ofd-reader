<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { blockText, type GongwenBlock } from '@/lib/gongwen'

const props = defineProps<{
  mode: 'section' | 'tour' | null
  title: string
  blocks: GongwenBlock[]
}>()
const emit = defineEmits<{
  close: []
  locate: [paragraph: number, quote?: string]
}>()

const dialog = ref<HTMLDialogElement>()
const taskIndex = ref(0)
const chapterIndex = ref(0)
let lastWheel = 0

const chapters = computed(() => {
  const headings = props.blocks.flatMap((block, p) =>
    block.k === 'h2' ? [{ p, title: blockText(block) }] : [],
  )
  if (!headings.length) {
    return props.blocks.flatMap((block, p) =>
      ['title', 'body', 'item'].includes(block.k)
        ? [{ p, title: block.k === 'title' ? blockText(block) : '第 ' + (p + 1) + ' 段', excerpt: blockText(block) }]
        : [],
    )
  }
  return headings.map((heading, i) => {
    const body = props.blocks.slice(heading.p + 1, headings[i + 1]?.p)
    const first = body.find(b => b.k === 'body' || b.k === 'item')
    return { ...heading, excerpt: first ? blockText(first) : '' }
  })
})

// Only show details explicitly present in the same clause as the source excerpt.
const tasks = computed(() => props.blocks.flatMap((block, p) => {
  if (block.k !== 'item') return []
  const raw = blockText(block)
  const heading = raw.match(/^（[一二三四五六七八九十\d]+）([^：:。]{2,18})[：:。]/)
  if (!heading) return []
  const firstClause = raw.slice(heading[0].length).split(/[。；]/)[0]
  if (!firstClause) return []
  const deadline = firstClause.match(/(?:\d{4}年)?\d{1,2}月\d{1,2}日(?:前|至(?:\d{4}年)?\d{1,2}月\d{1,2}日)|每周[一二三四五六日天]\s*\d{1,2}:\d{2}前/)?.[0]
  const owner = firstClause.match(/(?:^|，)(各单位|各区县环保分局|各区政府|市局|属地分局)(?=，|每周|统一|完成|负责|应|须|于|结合|开展|组织)/)?.[1]
  return [{ p, title: heading[1], quote: firstClause, deadline, owner }]
}))
const task = computed(() => tasks.value[taskIndex.value])
const chapter = computed(() => chapters.value[chapterIndex.value])
const nearbyTasks = computed(() => {
  const start = Math.max(0, Math.min(taskIndex.value - 1, tasks.value.length - 3))
  return tasks.value.slice(start, start + 3).map((entry, i) => ({ entry, index: start + i }))
})
const nearbyChapters = computed(() => chapters.value
  .slice(Math.max(0, chapterIndex.value - 2), chapterIndex.value + 3)
  .map((entry, i) => ({ entry, index: Math.max(0, chapterIndex.value - 2) + i })))

watch(() => props.mode, (mode) => {
  if (mode && !dialog.value?.open) {
    const highlighted = tasks.value.findIndex(item => item.deadline && item.owner)
    taskIndex.value = Math.max(0, highlighted)
    chapterIndex.value = 0
    dialog.value?.showModal()
  } else if (!mode && dialog.value?.open) {
    dialog.value.close()
  }
}, { flush: 'post' })

function stepChapter(delta: number): void {
  chapterIndex.value = Math.max(0, Math.min(chapters.value.length - 1, chapterIndex.value + delta))
}

function stepByWheel(event: WheelEvent): void {
  if (Math.abs(event.deltaY) < 12 || performance.now() - lastWheel < 420) return
  lastWheel = performance.now()
  stepChapter(Math.sign(event.deltaY))
}

function keydown(event: KeyboardEvent): void {
  if (event.target instanceof HTMLSelectElement) return
  if (props.mode !== 'tour' || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault()
  stepChapter(event.key === 'ArrowRight' ? 1 : -1)
}
</script>

<template>
  <dialog ref="dialog" class="spatial" aria-labelledby="spatial-title"
    @close="emit('close')" @keydown.stop="keydown">
    <div class="spatial-shell">
      <div class="spatial-top">
        <div class="spatial-modes" id="spatial-title">
          <strong>{{ mode === 'section' ? '公文剖面' : '章节漫游' }}</strong>
          <span>{{ title }}</span>
        </div>
        <button type="button" autofocus @click="emit('close')">返回阅读</button>
      </div>

      <div v-if="mode === 'section' && task" class="section-view">
        <div class="exploded" aria-label="责任与时限、任务和原文三层剖面">
          <div class="plane facts">
            <div class="plane-label">责任与时限</div>
            <div class="plane-row">
              <span>{{ task.owner || '责任单位未识别' }}</span>
              <span class="lit">{{ task.deadline || '本条未识别到日期' }}</span>
            </div>
          </div>
          <div class="plane tasks">
            <div class="plane-label">任务</div>
            <div class="plane-row">
              <button v-for="{ entry, index } in nearbyTasks" :key="entry.p" type="button"
                :aria-pressed="index === taskIndex" @click="taskIndex = index">{{ entry.title }}</button>
            </div>
          </div>
          <div class="plane paper">
            <div class="plane-label">OFD 原文</div>
            <h2>{{ title }}</h2>
            <button type="button" class="paper-quote" @click="emit('locate', task.p, task.quote)">
              {{ task.quote }}
            </button>
          </div>
          <div class="connection" aria-hidden="true"></div>
        </div>
        <div class="spatial-detail">
          <h2>{{ task.title }}</h2>
          <dl>
            <dt>责任单位</dt><dd>{{ task.owner || '本条未识别' }}</dd>
            <dt>时限</dt><dd>{{ task.deadline || '本条未识别' }}</dd>
          </dl>
          <button type="button" class="source-button" @click="emit('locate', task.p, task.quote)">查看原文</button>
          <label class="task-select">切换任务
            <select v-model.number="taskIndex">
              <option v-for="(entry, index) in tasks" :key="entry.p" :value="index">{{ entry.title }}</option>
            </select>
          </label>
        </div>
      </div>
      <div v-else-if="mode === 'section'" class="spatial-empty">当前公文没有识别到可展开的任务条目。</div>

      <div v-else-if="mode === 'tour' && chapter" class="tour-view">
        <div class="tour-track" @wheel.prevent="stepByWheel">
          <button v-for="{ entry, index } in nearbyChapters" :key="entry.p" type="button"
            class="chapter-sheet" :class="{ current: index === chapterIndex }"
            :style="{ '--offset': index - chapterIndex, '--distance': Math.abs(index - chapterIndex) }"
            :aria-current="index === chapterIndex ? 'step' : undefined"
            @click="index === chapterIndex ? emit('locate', entry.p) : chapterIndex = index">
            <span class="chapter-number">{{ String(index + 1).padStart(2, '0') }}</span>
            <strong>{{ entry.title }}</strong>
            <span class="chapter-excerpt">{{ entry.excerpt }}</span>
          </button>
        </div>
        <div class="tour-controls">
          <button type="button" :disabled="chapterIndex === 0" @click="stepChapter(-1)">← 上一章</button>
          <label>章节
            <select v-model.number="chapterIndex">
              <option v-for="(entry, index) in chapters" :key="entry.p" :value="index">{{ entry.title }}</option>
            </select>
          </label>
          <button type="button" :disabled="chapterIndex === chapters.length - 1" @click="stepChapter(1)">下一章 →</button>
          <button type="button" class="source-button" @click="emit('locate', chapter.p)">阅读这一章</button>
        </div>
      </div>
      <div v-else-if="mode === 'tour'" class="spatial-empty">当前公文没有可浏览的章节或正文。</div>
    </div>
  </dialog>
</template>

<style scoped src="./spatial-reading.css"></style>
