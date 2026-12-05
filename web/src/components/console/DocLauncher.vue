<script setup lang="ts">
import { ref } from 'vue'
import { parseDoc, SAMPLE_DOC } from '@/lib/doc'
import { useSession } from '@/stores/session'

/**
 * 文档入口：粘贴一份公文 → 拆段 → 建任务。
 * 也负责切换已有任务（任务列表来自 store，不在这里重复请求）。
 */
const s = useSession()
const emit = defineEmits<{ toggleArtifactsAdmin: [] }>()
const text = ref(SAMPLE_DOC)
const open = ref(false)
const creating = ref(false)
const runningAll = ref(false)

async function create(): Promise<void> {
  creating.value = true
  const ok = await s.createJob(parseDoc(text.value))
  creating.value = false
  if (ok) open.value = false
}

async function runAll(): Promise<void> {
  if (runningAll.value || s.busy) return
  runningAll.value = true
  try {
    if (!s.job) {
      const ok = await s.createJob(parseDoc(text.value))
      if (!ok) return
    }
    for (const st of s.stages) {
      const status = s.job?.stages?.[st.id]?.status
      if (status === 'done' || status === 'edited') continue
      const ok = await s.runStage(st.id)
      if (!ok) break
    }
  } finally {
    runningAll.value = false
  }
}

async function pick(e: Event): Promise<void> {
  const id = (e.target as HTMLSelectElement).value
  if (id) await s.loadJob(id)
}
</script>

<template>
  <div class="launcher">
    <div class="row">
      <button class="btn" :class="{ primary: !s.job }" @click="open = !open">
        {{ open ? '收起' : '＋ 载入文档' }}
      </button>

      <select v-if="s.jobs.length" class="sel" :value="s.job?.id ?? ''" @change="pick">
        <option v-for="j in s.jobs" :key="j.id" :value="j.id">
          {{ j.title.slice(0, 22) }} · {{ j.doneStages }}/{{ s.stages.length }}
        </option>
      </select>

      <span v-if="s.job" class="cur">
        <b>{{ s.job.title || '未命名任务' }}</b>
        <em>{{ s.job.id }}</em>
      </span>
      <div class="grow"></div>
      <button class="btn primary" :disabled="runningAll || s.busy" @click="runAll">
        {{ runningAll ? '全流程执行中…' : '▶ 一键运行全流程' }}
      </button>
      <button class="btn" title="配置文稿分析模块、图表展示与随文注释密度" @click="emit('toggleArtifactsAdmin')">
        ⚙ 分析配置
      </button>
      <RouterLink to="/" class="btn" title="前往演示舞台查看效果">舞台演示 ↗</RouterLink>
    </div>

    <div v-if="open" class="box">
      <textarea v-model="text" spellcheck="false" placeholder="粘贴公文正文，一行一段" />
      <div class="acts">
        <button class="btn sm" @click="text = SAMPLE_DOC">示例</button>
        <span class="hint">首行作文档标题，末两行识别为落款与成文日期</span>
        <div class="grow"></div>
        <button class="btn sm primary" :disabled="creating" @click="create">
          {{ creating ? '建任务中…' : '建任务' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.launcher {
  border-bottom: 1px solid var(--line);
  background: var(--sunken);
  padding: 9px 16px;
}
.row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.sel {
  height: 27px;
  max-width: 260px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--sub);
  font-size: 11px;
  padding: 0 6px;
  outline: none;
}
.cur {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.cur b {
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cur em {
  font: 9.5px/1 var(--mono);
  color: var(--dim);
}
.box {
  margin-top: 9px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
textarea {
  width: 100%;
  height: 116px;
  resize: vertical;
  border: 1px solid var(--line-strong);
  border-radius: var(--r-md);
  background: var(--sunken);
  color: var(--txt);
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.7;
  padding: 9px 12px;
  outline: none;
}
textarea:focus {
  border-color: rgba(229, 180, 92, 0.45);
}
.acts {
  display: flex;
  align-items: center;
  gap: 8px;
}
.hint {
  font-size: 10px;
  color: var(--dim);
}
.grow {
  flex: 1;
}
</style>
