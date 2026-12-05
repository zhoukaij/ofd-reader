<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { SelectionAnchor } from '@/lib/annotations'
import { useUi } from '@/stores/ui'

defineOptions({ name: 'ContextMenu' })

const props = defineProps<{
  resolve: () => SelectionAnchor | null
  explain?: (a: SelectionAnchor) => void
  search?: (a: SelectionAnchor) => void
  ask?: (a: SelectionAnchor) => void
}>()

const ui = useUi()
const open = ref(false)
const anchor = ref<SelectionAnchor | null>(null)
const pos = ref({ left: 0, top: 0 })

function close(): void {
  open.value = false
  anchor.value = null
}

function onContextMenu(e: MouseEvent): void {
  const el = e.target as HTMLElement | null
  if (!el?.closest?.('.sheet')) return
  const sel = props.resolve()
  if (!sel || !sel.quote.trim()) return
  e.preventDefault()
  anchor.value = sel
  const w = 216
  const h = 230
  pos.value = {
    left: Math.min(e.clientX, window.innerWidth - w - 10),
    top: Math.min(e.clientY, window.innerHeight - h - 10),
  }
  open.value = true
}

function onDown(e: MouseEvent): void {
  if (!open.value) return
  if (!(e.target as HTMLElement | null)?.closest?.('.ctx-menu')) close()
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && open.value) close()
}

function doSearch(): void {
  const a = anchor.value
  close()
  if (a) props.search?.(a)
}

function doExplain(): void {
  const a = anchor.value
  close()
  if (a) props.explain?.(a)
}

function doAsk(): void {
  const a = anchor.value
  close()
  if (a) props.ask?.(a)
}

async function doCopy(): Promise<void> {
  const a = anchor.value
  close()
  if (!a) return
  const text = `「${a.quote}」（摘自第 ${a.p + 1} 段）`
  try {
    await navigator.clipboard.writeText(text)
    ui.push('已复制选文及出处', 'ok')
  } catch {
    ui.push('复制失败，请手动复制', 'err')
  }
}

onMounted(() => {
  document.addEventListener('contextmenu', onContextMenu)
  document.addEventListener('mousedown', onDown)
  document.addEventListener('keydown', onKey)
})

onBeforeUnmount(() => {
  document.removeEventListener('contextmenu', onContextMenu)
  document.removeEventListener('mousedown', onDown)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open && anchor"
      class="ctx-menu"
      role="menu"
      :style="{ left: pos.left + 'px', top: pos.top + 'px' }"
    >
      <div class="ctx-quote">「{{ anchor.quote.length > 16 ? anchor.quote.slice(0, 16) + '…' : anchor.quote }}」</div>
      <button type="button" class="ctx-item" @click="doSearch">
        <span>🔍 查找全文</span><em>定位全部命中</em>
      </button>
      <button type="button" class="ctx-item" @click="doExplain">
        <span>💡 词义解释</span><em>结合上下文</em>
      </button>
      <button type="button" class="ctx-item" @click="doAsk">
        <span>💬 针对此句提问</span><em>带入对话栏</em>
      </button>
      <div class="ctx-sep"></div>
      <button type="button" class="ctx-item" @click="doCopy">
        <span>📋 复制（带出处）</span><em>第 {{ anchor.p + 1 }} 段</em>
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.ctx-menu {
  position: fixed;
  z-index: 2600;
  width: 216px;
  padding: 6px;
  border-radius: 10px;
  background: #fbf8f1;
  border: 1px solid rgba(90, 74, 52, 0.22);
  box-shadow: 0 12px 30px rgba(20, 16, 10, 0.24);
  color: #2b241c;
  font-family: var(--ui, system-ui, sans-serif);
}
.ctx-quote {
  padding: 4px 8px 6px;
  font-size: 11px;
  color: #7c6f5f;
  border-bottom: 1px solid rgba(90, 74, 52, 0.12);
  margin-bottom: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ctx-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #2b241c;
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}
.ctx-item:hover {
  background: rgba(182, 59, 43, 0.09);
  color: #8f2619;
}
.ctx-item em {
  font-style: normal;
  font-size: 10px;
  color: #8c7f6f;
}
.ctx-sep {
  height: 1px;
  background: rgba(90, 74, 52, 0.12);
  margin: 4px 0;
}
.ctx-annos {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
}
.ctx-lbl {
  font-size: 10.5px;
  color: #8c7f6f;
  margin-right: 2px;
}
.ctx-pill {
  flex: 1;
  height: 22px;
  border: 1px solid rgba(90, 74, 52, 0.2);
  border-radius: 5px;
  background: #f3ede0;
  color: #3d3428;
  font-size: 10.5px;
  cursor: pointer;
}
.ctx-pill:hover {
  border-color: #b63b2b;
  color: #b63b2b;
}
</style>
