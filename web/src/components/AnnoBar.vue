<script setup lang="ts">
/**
 * 手动批注工具条：在纸上拖选一句话 → 选类别 → 写一句 → 保存。
 *
 * 为什么做成浮条而不是右栏的表单：
 * 批注的落点是"原文里的那几个字"，让人先去右栏填表、再回来找那句话，
 * 十次有九次标错段。浮条就跟着选区走，位置即语义。
 *
 * 为什么由外面传 resolve 进来：
 * 舞台引擎（stage/engine.js）是单独一块 128 KB 的 chunk，只在进舞台时动态加载。
 * 这里若静态 import 它，会把整块引擎拖进首屏，还会重复加载一份。
 * 所以「选区 → 段落号 + 偏移」的换算留在引擎里，这里只负责界面。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { ANNO_KINDS, annoLabel, type AnnoKind, type SelectionAnchor } from '@/lib/annotations'
import { useAnnoStore } from '@/stores/anno'

const props = defineProps<{
  /** 把当前选区换算成「第几段第几个字」；不在纸面上时返回 null */
  resolve: () => SelectionAnchor | null
  /** 划词「解释」：交给右栏产物面板（只有它知道该查什么、结果放哪） */
  explain?: (anchor: SelectionAnchor) => void
  /** 划词「检索本文」 */
  search?: (anchor: SelectionAnchor) => void
}>()
const emit = defineEmits<{ added: [p: number] }>()

const store = useAnnoStore()
const open = ref(false)
const anchor = ref<SelectionAnchor | null>(null)
const kind = ref<AnnoKind | null>(null)
const text = ref('')
const inputEl = ref<HTMLInputElement | null>(null)
const pos = ref({ left: 0, top: 0 })

const brief = computed(() => {
  const q = anchor.value?.quote ?? ''
  return q.length > 18 ? q.slice(0, 18) + '…' : q
})
const activeTip = computed(() => (kind.value ? annoLabel(kind.value) : ''))

let timer = 0

function place(): void {
  const sel = window.getSelection()
  let r = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null
  if (!r || (!r.width && !r.height)) {
    // 拿不到矩形时落在画面中上，总比飘到屏幕外好
    pos.value = { left: window.innerWidth / 2, top: 120 }
    return
  }
  const half = 243
  const left = Math.min(Math.max(r.left + r.width / 2, half + 8), window.innerWidth - half - 8)
  const above = r.top - 52
  const top = above >= 8 ? above : Math.min(r.bottom + 12, window.innerHeight - 60)
  pos.value = { left, top }
}

function show(sel: SelectionAnchor): void {
  anchor.value = sel
  kind.value = null
  text.value = ''
  open.value = true
  place()
}

function close(): void {
  open.value = false
  kind.value = null
  text.value = ''
  anchor.value = null
}

function pick(k: AnnoKind): void {
  kind.value = k
  void nextTick(() => inputEl.value?.focus())
}

function back(): void {
  kind.value = null
  text.value = ''
}

/**
 * 划词动作：解释 / 检索。
 * 这两件事都不改原文，也不落存储——所以不进「批注」那套 kind → 写一句 → 保存的流程，
 * 点完就收起浮条，结果由右栏面板接住。
 */
function ask(action: 'explain' | 'search'): void {
  const a = anchor.value
  if (!a) return
  if (action === 'explain') props.explain?.(a)
  else props.search?.(a)
  close()
}

function save(): void {
  const a = anchor.value
  if (!a || !kind.value) return
  store.add({ p: a.p, start: a.start, len: a.len, quote: a.quote, kind: kind.value, text: text.value })
  // 存完把选区收掉：纸上留着高亮，看起来像"还没保存"
  window.getSelection()?.removeAllRanges()
  emit('added', a.p)
  close()
}

function onMouseUp(e: MouseEvent): void {
  if ((e.target as HTMLElement | null)?.closest?.('.anno-bar')) return
  window.clearTimeout(timer)
  // 等浏览器把选区定下来再读；不等会读到上一次的范围
  timer = window.setTimeout(() => {
    const sel = props.resolve()
    if (!sel) {
      if (open.value) close()
      return
    }
    show(sel)
  }, 10)
}

function onPointerDown(e: PointerEvent): void {
  if ((e.target as HTMLElement | null)?.closest?.('.anno-bar')) return
  if (open.value) close()
}

function onScroll(): void {
  if (open.value) close()
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && open.value) {
    // 只收掉浮条，不把这次 Esc 让给引擎（否则会顺手退出段落聚焦）
    e.stopPropagation()
    close()
  }
}

onMounted(() => {
  document.addEventListener('mouseup', onMouseUp)
  document.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('keydown', onKey, true)
})

onBeforeUnmount(() => {
  window.clearTimeout(timer)
  document.removeEventListener('mouseup', onMouseUp)
  document.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('scroll', onScroll, true)
  window.removeEventListener('keydown', onKey, true)
})
</script>

<template>
  <div v-if="open && anchor" class="anno-bar" role="dialog" aria-label="手动批注"
    :style="{ left: pos.left + 'px', top: pos.top + 'px' }">
    <template v-if="!kind">
      <span class="ab-t">批注</span>
      <span class="ab-q" :title="anchor.quote">「{{ brief }}」</span>
      <button v-for="k in ANNO_KINDS" :key="k.kind" type="button" class="ab-k" :data-kind="k.kind"
        :title="k.tip" @click="pick(k.kind)">{{ k.label }}</button>
      <span class="ab-sep"></span>
      <button type="button" class="ab-go" title="查这段文字的释义（只查词典与文内定义，不编造）"
        @click="ask('explain')">解释</button>
      <button type="button" class="ab-go" title="在本文中检索这段文字" @click="ask('search')">检索</button>
      <button type="button" class="ab-x" aria-label="取消批注" @click="close">✕</button>
    </template>
    <template v-else>
      <b class="ab-kind" :data-kind="kind">{{ activeTip }}</b>
      <input ref="inputEl" v-model="text" class="ab-in" maxlength="60" placeholder="写一句，可留空"
        aria-label="批注内容" @keydown.enter.prevent="save" @keydown.esc.prevent="back" />
      <button type="button" class="ab-save" @click="save">保存</button>
      <button type="button" class="ab-x" aria-label="返回类别" @click="back">←</button>
    </template>
  </div>
</template>

<style scoped>
/* 用写死的暖白，不跟主题令牌：浮条永远压在纸上，而舞台页会把 :root 换成暗场。
   跟令牌走的话，夜场下会出现一块黑条贴在白纸上。 */
.anno-bar {
  position: fixed;
  z-index: 96;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 486px;
  padding: 6px 7px 6px 10px;
  border: 1px solid rgba(156, 108, 26, 0.32);
  border-radius: 9px;
  background: #fbf8f0;
  color: #23252a;
  font: 11.5px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  box-shadow: 0 2px 4px rgba(72, 56, 28, 0.12), 0 14px 30px -12px rgba(72, 56, 28, 0.4);
}
.ab-t {
  color: #9c6c1a;
  font-weight: 600;
  letter-spacing: 0.04em;
}
.ab-q {
  max-width: 132px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #6e727a;
}
.ab-k,
.ab-save,
.ab-x {
  height: 23px;
  padding: 0 8px;
  border: 1px solid rgba(70, 54, 26, 0.22);
  border-radius: 6px;
  background: transparent;
  color: #54585f;
  font: inherit;
  cursor: pointer;
}
.ab-k:hover {
  border-color: rgba(156, 108, 26, 0.5);
  background: rgba(156, 108, 26, 0.1);
}
.ab-k[data-kind='deadline'] {
  color: #9c6c1a;
}
.ab-k[data-kind='owner'] {
  color: #237f72;
}
.ab-k[data-kind='risk'] {
  color: #ae352c;
}
.ab-x {
  padding: 0 6px;
  border-color: transparent;
  color: #8e929a;
}
.ab-x:hover {
  color: #23252a;
  background: rgba(70, 54, 26, 0.07);
}
/* 解释 / 检索：与批注类别之间加一道竖线 —— 前四个是「写一条」，后两个是「查一下」，
   混排在一起会让人以为也是批注类型。 */
.ab-sep {
  width: 1px;
  height: 14px;
  margin: 0 1px;
  background: rgba(70, 54, 26, 0.18);
}
.ab-go {
  height: 23px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: #3f5f8a;
  font: inherit;
  cursor: pointer;
}
.ab-go:hover {
  border-color: rgba(63, 95, 138, 0.32);
  background: rgba(63, 95, 138, 0.1);
}
.ab-kind {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(156, 108, 26, 0.12);
  color: #9c6c1a;
  font-weight: 600;
}
.ab-kind[data-kind='owner'] {
  background: rgba(35, 127, 114, 0.12);
  color: #237f72;
}
.ab-kind[data-kind='risk'] {
  background: rgba(174, 53, 44, 0.12);
  color: #ae352c;
}
.ab-in {
  width: 168px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid rgba(70, 54, 26, 0.22);
  border-radius: 6px;
  background: #ece6d9;
  color: #23252a;
  font: inherit;
  outline: none;
}
.ab-in:focus {
  border-color: rgba(156, 108, 26, 0.5);
}
.ab-save {
  border-color: transparent;
  background: linear-gradient(150deg, #e8be72, #c89a44);
  color: #241a07;
  font-weight: 600;
}
.ab-save:hover {
  filter: brightness(1.05);
}
</style>
