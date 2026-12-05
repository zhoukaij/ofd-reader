<script setup lang="ts">
import { computed } from 'vue'
import { useSession } from '@/stores/session'
import type { StageState } from '@/api/types'

/**
 * 步骤列表 + 流程链。
 * 状态点直接映射后端 stages[].status；这次跑多久（latencyMs）也一并显示，
 * 因为「哪一步慢」是调编排时最常看的信息。
 */
const s = useSession()

interface Row {
  id: string
  name: string
  kind: string
  desc: string
  state: StageState | undefined
  idx: number
}

const rows = computed<Row[]>(() =>
  s.stages.map((st, i) => ({
    id: st.id,
    name: st.name,
    kind: st.kind,
    desc: st.desc ?? '',
    state: s.job?.stages?.[st.id],
    idx: i,
  })),
)

const currentIdx = computed(() => rows.value.findIndex((r) => r.id === s.sel))

function dotClass(st?: StageState): string {
  const v = st?.status ?? 'idle'
  return v === 'done' || v === 'edited' || v === 'error' || v === 'running' ? v : 'idle'
}

function statusLabel(st?: StageState): string {
  const v = st?.status ?? 'idle'
  if (v === 'done') return '已完成'
  if (v === 'edited') return '已微调'
  if (v === 'running') return '执行中…'
  if (v === 'error') return '失败'
  return '待执行'
}

function kindLabel(k: string): string {
  return k === 'code' ? '规则' : '模型'
}

const doneCount = computed(() => rows.value.filter((r) => r.state?.status === 'done' || r.state?.status === 'edited').length)
const progressPct = computed(() => (rows.value.length ? Math.round((doneCount.value / rows.value.length) * 100) : 0))

function ms(st?: StageState): string {
  if (!st?.latencyMs) return ''
  return st.latencyMs > 1000 ? (st.latencyMs / 1000).toFixed(1) + 's' : st.latencyMs + 'ms'
}
</script>

<template>
  <aside class="side">
    <div class="hd">
      <h2>编排流程</h2>
      <span class="n">{{ doneCount }}/{{ rows.length }}</span>
    </div>
    <div class="prog"><i :style="{ width: progressPct + '%' }"></i></div>

    <nav class="flow">
      <template v-for="(r, i) in rows" :key="'c' + r.id">
        <button
          class="chip"
          :class="{ on: s.sel === r.id, done: r.state?.status === 'done', error: r.state?.status === 'error' }"
          @click="s.select(r.id)"
        >
          {{ r.name }}
        </button>
        <span v-if="i < rows.length - 1" class="arw">→</span>
      </template>
    </nav>

    <div class="list">
      <button
        v-for="r in rows"
        :key="r.id"
        class="step"
        :class="{ on: s.sel === r.id }"
        @click="s.select(r.id)"
      >
        <span class="l1">
          <span class="idx">{{ String(r.idx + 1).padStart(2, '0') }}</span>
          <i class="dot" :class="dotClass(r.state)"></i>
          <span class="nm">{{ r.name }}</span>
          <span class="kind" :class="r.kind">{{ kindLabel(r.kind) }}</span>
        </span>
        <span class="l2">
          <span>{{ statusLabel(r.state) }}</span>
          <span v-if="ms(r.state)">· {{ ms(r.state) }}</span>
          <span v-if="r.state?.model">· {{ r.state.model }}</span>
        </span>
      </button>
    </div>

    <div class="ft">
      <p v-if="rows[currentIdx]?.desc" class="desc">{{ rows[currentIdx].desc }}</p>
    </div>
  </aside>
</template>

<style scoped>
.side {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--line);
  background: var(--sunken);
}
.hd {
  padding: 11px 12px 8px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.hd h2 {
  margin: 0;
  flex: 1;
  font-size: 10px;
  letter-spacing: 0.16em;
  color: var(--muted);
  font-weight: 600;
}
.hd .n {
  font: 9.5px/1 var(--mono);
  color: var(--dim);
}
.prog {
  height: 3px;
  margin: 0 12px 6px;
  border-radius: 99px;
  background: var(--line);
  overflow: hidden;
}
.prog i {
  display: block;
  height: 100%;
  background: var(--gold);
  transition: width 0.25s ease;
}

.flow {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 10px 8px;
  overflow-x: auto;
  flex-wrap: wrap;
}
.chip {
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 3px 8px;
  font-size: 10.5px;
  color: var(--sub);
  background: var(--raise-1);
  cursor: pointer;
  white-space: nowrap;
  transition: 0.15s;
}
.chip.on {
  border-color: rgba(229, 180, 92, 0.45);
  color: var(--gold);
  background: var(--gold-soft);
}
.chip.done {
  border-color: rgba(35, 127, 114, 0.28);
}
.chip.error {
  border-color: rgba(174, 53, 44, 0.4);
  color: var(--red);
}
.arw {
  color: var(--dim);
  font-size: 10px;
}

.list {
  flex: 1;
  overflow-y: auto;
  padding: 2px 8px 12px;
}
.step {
  display: block;
  width: 100%;
  text-align: left;
  border: 1px solid transparent;
  background: transparent;
  border-radius: 9px;
  padding: 8px 9px;
  margin-bottom: 4px;
  cursor: pointer;
  color: var(--sub);
  transition: 0.15s;
}
.step:hover {
  background: var(--raise-1);
  color: var(--txt);
}
.step.on {
  background: rgba(229, 180, 92, 0.08);
  border-color: rgba(229, 180, 92, 0.26);
}
.l1 {
  display: flex;
  align-items: center;
  gap: 7px;
}
.idx {
  font: 9.5px/1 var(--mono);
  color: var(--dim);
  width: 15px;
  flex: 0 0 15px;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dim);
  flex: 0 0 auto;
}
.dot.done {
  background: var(--teal);
  box-shadow: 0 0 7px rgba(95, 208, 192, 0.7);
}
.dot.edited {
  background: var(--gold);
  box-shadow: 0 0 7px rgba(229, 180, 92, 0.7);
}
.dot.error {
  background: var(--red);
  box-shadow: 0 0 7px rgba(217, 68, 60, 0.7);
}
.dot.running {
  background: var(--blue);
  animation: pulse 1s infinite;
}
@keyframes pulse {
  0%,
  100% {
    opacity: 0.35;
  }
  50% {
    opacity: 1;
  }
}
.nm {
  flex: 1;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kind {
  font: 8.5px/1 var(--mono);
  padding: 1px 4px;
  border-radius: 3px;
  color: var(--dim);
  border: 1px solid var(--line);
}
.kind.llm {
  color: var(--blue);
  border-color: rgba(127, 168, 232, 0.3);
  background: rgba(127, 168, 232, 0.08);
}
.kind.code {
  color: var(--teal);
  border-color: rgba(35, 127, 114, 0.28);
  background: rgba(35, 127, 114, 0.08);
}
.l2 {
  display: flex;
  gap: 6px;
  margin-top: 4px;
  padding-left: 22px;
  font: 9px/1 var(--mono);
  color: var(--dim);
}
.ft {
  border-top: 1px solid var(--line);
  padding: 8px 12px 10px;
}
.desc {
  margin: 0;
  font-size: 9.5px;
  line-height: 1.5;
  color: var(--dim);
}
</style>
