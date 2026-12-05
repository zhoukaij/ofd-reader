<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { api } from '@/api'
import type { ParagraphIn, PolicyDetail } from '@/api/types'
import { blockText } from '@/lib/gongwen'
import { useDocStore } from '@/stores/doc'
import { useUi } from '@/stores/ui'

defineOptions({ name: 'PolicyModal' })

const docStore = useDocStore()
const ui = useUi()

const open = ref(false)
const loading = ref(false)
const detail = ref<PolicyDetail | null>(null)

const paragraphs = computed<ParagraphIn[]>(() =>
  docStore.blocks.map((b) => ({ k: b.k, t: blockText(b) })),
)

function close(): void {
  open.value = false
}

async function onPolicyReq(e: Event): Promise<void> {
  const d = (e as CustomEvent<{ term?: string; policySource?: string }>).detail
  if (!d) return
  open.value = true
  loading.value = true
  detail.value = null
  try {
    detail.value = await api.reader.policy(paragraphs.value, d.term || '', d.policySource || '')
  } catch (err) {
    ui.push((err as Error).message || '读取政策原文失败', 'err')
    open.value = false
  } finally {
    loading.value = false
  }
}

async function copyExcerpt(): Promise<void> {
  if (!detail.value) return
  const txt = `《${detail.value.title}》${detail.value.docNo ? `（${detail.value.docNo}）` : ''} ${detail.value.article}\n${detail.value.excerpt}`
  try {
    await navigator.clipboard.writeText(txt)
    ui.push('已复制政策条款原文', 'ok')
  } catch {
    ui.push('复制失败', 'err')
  }
}

function jumpInternal(): void {
  if (typeof detail.value?.p !== 'number') return
  const p = detail.value.p
  close()
  window.dispatchEvent(new CustomEvent('xiyue:locate', { detail: { p, start: 0, len: 12, quote: '' } }))
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && open.value) {
    e.stopPropagation()
    close()
  }
}

onMounted(() => {
  window.addEventListener('xiyue:policy', onPolicyReq)
  window.addEventListener('keydown', onKey, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('xiyue:policy', onPolicyReq)
  window.removeEventListener('keydown', onKey, true)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="pm-mask" @click.self="close">
      <div class="pm-card" role="dialog" aria-label="政策原文件对照">
        <div class="pm-head">
          <div class="pm-badge">政策原文件依据</div>
          <button type="button" class="pm-x" aria-label="关闭" @click="close">✕</button>
        </div>

        <div v-if="loading" class="pm-loading">正在检索政策原文与条款…</div>

        <template v-else-if="detail">
          <h2 class="pm-title">{{ detail.title }}</h2>
          <div class="pm-meta">
            <span v-if="detail.docNo"><b>文号</b>{{ detail.docNo }}</span>
            <span v-if="detail.issuer"><b>发布机关</b>{{ detail.issuer }}</span>
            <span v-if="detail.effectiveDate"><b>施行日期</b>{{ detail.effectiveDate }}</span>
            <span v-if="detail.article"><b>对应条款</b>{{ detail.article }}</span>
          </div>

          <div class="pm-excerpt">
            <div class="pm-ex-lbl">原文摘录 · 关联词条「{{ detail.term }}」</div>
            <p>{{ detail.excerpt }}</p>
          </div>

          <div class="pm-foot">
            <button v-if="detail.kind === 'internal' && typeof detail.p === 'number'" type="button" class="pm-btn primary" @click="jumpInternal">
              定位到本文第 {{ detail.p + 1 }} 段
            </button>
            <button type="button" class="pm-btn" @click="copyExcerpt">复制条款原文</button>
            <div class="grow"></div>
            <button type="button" class="pm-btn" @click="close">关闭</button>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.pm-mask {
  position: fixed;
  inset: 0;
  z-index: 2800;
  background: rgba(8, 11, 18, 0.58);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.pm-card {
  width: min(560px, 100%);
  padding: 18px 20px 16px;
  border-radius: 14px;
  border: 1px solid rgba(229, 180, 92, 0.38);
  background: linear-gradient(150deg, rgba(24, 30, 44, 0.96), rgba(13, 17, 26, 0.98));
  color: #edf1f8;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.14),
    0 28px 64px -14px rgba(0, 0, 0, 0.72),
    0 0 32px rgba(93, 134, 194, 0.22);
  animation: pm-in 0.28s cubic-bezier(0.22, 1, 0.36, 1) both;
}
.pm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.pm-badge {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: #e5b45c;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(229, 180, 92, 0.14);
  border: 1px solid rgba(229, 180, 92, 0.32);
}
.pm-x {
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #b8c2d4;
  cursor: pointer;
}
.pm-x:hover {
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
}
.pm-loading {
  padding: 28px 0;
  text-align: center;
  font-size: 12.5px;
  color: #9aa7bd;
}
.pm-title {
  margin: 0 0 10px;
  font-size: 16px;
  line-height: 1.45;
  color: #ffffff;
}
.pm-meta {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 14px;
}
.pm-meta span {
  padding: 6px 9px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 11.5px;
  color: #d6deec;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pm-meta b {
  font-size: 10px;
  font-weight: 500;
  color: #8b99b2;
}
.pm-excerpt {
  padding: 12px 14px;
  border-radius: 10px;
  background: rgba(93, 134, 194, 0.1);
  border: 1px solid rgba(93, 134, 194, 0.25);
  border-left: 3px solid #63a4ff;
}
.pm-ex-lbl {
  font-size: 10.5px;
  color: #8ebdff;
  margin-bottom: 6px;
}
.pm-excerpt p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.85;
  color: #f2f5fb;
}
.pm-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
}
.grow {
  flex: 1;
}
.pm-btn {
  height: 30px;
  padding: 0 12px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: #e6ecf7;
  font-size: 12px;
  cursor: pointer;
}
.pm-btn:hover {
  background: rgba(255, 255, 255, 0.15);
}
.pm-btn.primary {
  border-color: rgba(229, 180, 92, 0.5);
  background: rgba(229, 180, 92, 0.2);
  color: #ffd584;
}
@keyframes pm-in {
  from {
    opacity: 0;
    transform: perspective(900px) rotateX(-10deg) translate3d(0, 14px, -24px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: perspective(900px) rotateX(0deg) translate3d(0, 0, 0) scale(1);
  }
}
</style>
