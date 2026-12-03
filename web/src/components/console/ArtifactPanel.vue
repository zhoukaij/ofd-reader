<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useSession } from '@/stores/session'
import { useUi } from '@/stores/ui'

/**
 * 产物面板：JSON / 场景表 / 步骤定义 三视图。
 * 这里的核心判断是「产物是数据」——所以可编辑、可保存、可只跑下一步，
 * 而不是把编排结果当一段只读文本展示。
 */
const s = useSession()
const ui = useUi()

const view = ref<'json' | 'table' | 'def'>('json')
const draft = ref('')
const dirty = ref(false)

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** 产物形态不固定（ingest 是统计、perform 是 scenes），统一从里面找 scenes 数组 */
function scenesOf(art: unknown): Record<string, unknown>[] {
  if (Array.isArray(art)) return art.filter(isRecord)
  if (isRecord(art) && Array.isArray(art.scenes)) return art.scenes.filter(isRecord)
  return []
}

function pretty(v: unknown): string {
  if (v === undefined) return ''
  try {
    return JSON.stringify(v, null, 2)
  } catch {
    return String(v)
  }
}

const stage = computed(() => s.curStage)
const state = computed(() => (s.sel && s.job ? s.job.stages?.[s.sel] : undefined))
const art = computed(() => (s.sel && s.job ? s.job.artifacts?.[s.sel] : undefined))
const scenes = computed(() => scenesOf(art.value))
const curIdx = computed(() => s.stages.findIndex((x) => x.id === s.sel))

watch(
  art,
  (v) => {
    draft.value = pretty(v)
    dirty.value = false
  },
  { immediate: true },
)

watch(draft, () => {
  dirty.value = draft.value !== pretty(art.value)
})

function cell(v: unknown, max = 40): string {
  const t = typeof v === 'string' ? v : v == null ? '' : String(v)
  return t.length > max ? t.slice(0, max) + '…' : t
}

async function runThis(force = false): Promise<void> {
  if (!s.sel) return
  await s.runStage(s.sel, force)
}

/** 跑完后续：第一步失败就停，不把错误往下游扩散 */
async function runRest(): Promise<void> {
  for (let i = curIdx.value + 1; i < s.stages.length; i++) {
    const ok = await s.runStage(s.stages[i].id)
    if (!ok) break
  }
}

async function save(): Promise<void> {
  if (!s.sel) return
  let parsed: unknown
  try {
    parsed = JSON.parse(draft.value)
  } catch (e) {
    ui.push('产物不是合法 JSON：' + (e as Error).message, 'err')
    return
  }
  const ok = await s.saveArtifact(s.sel, parsed)
  if (ok) dirty.value = false
}
</script>

<template>
  <section class="main">
    <div class="phead">
      <div>
        <h1>{{ stage?.name ?? '未选择步骤' }}</h1>
        <p>{{ stage?.desc || stage?.prompt?.slice(0, 120) || '选择左侧任一步骤查看它的产物。' }}</p>
      </div>
      <div class="meta">
        <div>
          状态 <b>{{ state?.status ?? '未跑' }}</b>
        </div>
        <div v-if="state?.latencyMs">耗时 <b>{{ state.latencyMs }}ms</b></div>
        <div v-if="state?.model">{{ state.model }}</div>
      </div>
    </div>

    <div v-if="state?.error" class="errbox">{{ state.error }}</div>

    <div class="tabs">
      <button class="tab" :class="{ on: view === 'json' }" @click="view = 'json'">产物 JSON</button>
      <button class="tab" :class="{ on: view === 'table' }" :disabled="!scenes.length" @click="view = 'table'">
        场景表 <span v-if="scenes.length">{{ scenes.length }}</span>
      </button>
      <button class="tab" :class="{ on: view === 'def' }" @click="view = 'def'">步骤定义</button>
    </div>

    <div class="artwrap">
      <template v-if="view === 'json'">
        <textarea
          v-model="draft"
          class="art"
          spellcheck="false"
          :placeholder="art === undefined ? '这一步还没有产物，点下方「运行本步」' : ''"
        />
      </template>

      <div v-else-if="view === 'table'" class="grid">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>技能</th>
              <th>标签</th>
              <th>落点</th>
              <th>字幕</th>
              <th>时长</th>
              <th>理由</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(sc, i) in scenes" :key="i">
              <td class="ix">{{ i + 1 }}</td>
              <td class="sk">{{ cell(sc.skill ?? sc.effect) }}</td>
              <td>{{ cell(sc.tag) }}</td>
              <td class="tg">{{ cell(sc.target, 34) }}</td>
              <td>{{ cell(sc.text ?? sc.caption, 46) }}</td>
              <td class="mono">{{ cell(sc.dur) }}/{{ cell(sc.hold) }}</td>
              <td class="why">{{ cell(sc.why, 60) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else class="def">
        <div class="dl">
          <span>id</span><code>{{ stage?.id }}</code> <span>类型</span><code>{{ stage?.kind }}</code>
        </div>
        <pre>{{ stage?.prompt || '（这一步是代码步骤，没有提示词）' }}</pre>
      </div>
    </div>

    <div class="acts">
      <button class="btn primary" :disabled="s.busy || !s.sel" @click="runThis(false)">运行本步</button>
      <button class="btn" :disabled="s.busy || !s.sel" @click="runThis(true)">强制重跑</button>
      <button class="btn teal" :disabled="s.busy || !s.sel" @click="runRest">跑完后续</button>
      <button class="btn" :disabled="s.busy || !dirty" @click="save">
        保存产物<span v-if="dirty" class="dotdirty"></span>
      </button>
      <div class="grow"></div>
      <span class="note">{{ dirty ? '有未保存修改' : '与后端一致' }}</span>
    </div>
  </section>
</template>

<style scoped>
.main {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  padding: 12px 16px 0;
}
.phead {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 10px;
}
.phead h1 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.phead p {
  margin: 4px 0 0;
  max-width: 660px;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--muted);
}
.meta {
  margin-left: auto;
  text-align: right;
  font: 9.5px/1.7 var(--mono);
  color: var(--dim);
  flex: 0 0 auto;
}
.meta b {
  color: var(--gold);
  font-weight: 500;
}
.errbox {
  margin-bottom: 9px;
  padding: 8px 11px;
  border: 1px solid rgba(217, 68, 60, 0.35);
  background: rgba(174, 53, 44, 0.07);
  border-radius: var(--r-sm);
  color: var(--red);
  font-size: 11px;
  line-height: 1.6;
}

.tabs {
  display: flex;
  gap: 2px;
  margin-bottom: 8px;
}
.tab {
  border: 1px solid transparent;
  background: transparent;
  color: var(--dim);
  font-size: 11px;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.tab:hover:not(:disabled) {
  color: var(--sub);
}
.tab.on {
  color: var(--txt);
  background: var(--raise-2);
  border-color: var(--line);
}
.tab:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.artwrap {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.art {
  flex: 1;
  min-height: 120px;
  width: 100%;
  resize: none;
  border: 1px solid var(--line-strong);
  border-radius: var(--r-md);
  background: var(--sunken);
  color: var(--txt);
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.7;
  padding: 12px 14px;
  outline: none;
  tab-size: 2;
}
.art:focus {
  border-color: rgba(229, 180, 92, 0.45);
  box-shadow: 0 0 0 3px rgba(229, 180, 92, 0.06);
}

.grid {
  flex: 1;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--sunken);
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
}
th {
  position: sticky;
  top: 0;
  background: var(--surface);
  text-align: left;
  font-weight: 500;
  color: var(--muted);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  padding: 8px 9px;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
td {
  padding: 7px 9px;
  border-bottom: 1px solid var(--raise-1);
  color: var(--sub);
  vertical-align: top;
}
tr:hover td {
  background: var(--raise-1);
}
.ix {
  color: var(--dim);
  font-family: var(--mono);
}
.sk {
  color: var(--gold);
  font-family: var(--mono);
  white-space: nowrap;
}
.tg {
  color: var(--txt);
}
.why {
  color: var(--dim);
  font-size: 10px;
  max-width: 220px;
}
.mono {
  font-family: var(--mono);
  white-space: nowrap;
  color: var(--dim);
}

.def {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--sunken);
  padding: 10px 12px;
  overflow: auto;
}
.dl {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10px;
  color: var(--dim);
}
.dl code {
  font-family: var(--mono);
  color: var(--teal);
  background: rgba(35, 127, 114, 0.08);
  padding: 2px 6px;
  border-radius: 3px;
}
.def pre {
  margin: 0;
  white-space: pre-wrap;
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.75;
  color: var(--sub);
}

.acts {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 10px 0 12px;
  flex-wrap: wrap;
}
.grow {
  flex: 1;
}
.note {
  font: 10px/1 var(--mono);
  color: var(--dim);
}
.dotdirty {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--gold);
  margin-left: 2px;
}
</style>
