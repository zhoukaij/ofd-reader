<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api } from '@/api'
import type { ArtifactsAdminConfig } from '@/api/types'
import { useUi } from '@/stores/ui'

defineOptions({ name: 'ArtifactsAdmin' })
const emit = defineEmits<{ close: [] }>()

const ui = useUi()
const loading = ref(false)
const saving = ref(false)
const cfg = ref<ArtifactsAdminConfig | null>(null)
const labels = ref<Record<string, string>>({})

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await api.adminArtifacts.get()
    cfg.value = res.config
    labels.value = res.labels
  } catch (e) {
    ui.push((e as Error).message || '读取产物配置失败', 'err')
  } finally {
    loading.value = false
  }
}

async function save(): Promise<void> {
  if (!cfg.value) return
  saving.value = true
  try {
    const res = await api.adminArtifacts.put(cfg.value)
    cfg.value = res.config
    ui.push(`产物配置已保存（指纹 ${res.config.fingerprint}），立即生效`, 'ok')
  } catch (e) {
    ui.push((e as Error).message || '保存失败', 'err')
  } finally {
    saving.value = false
  }
}

async function reset(): Promise<void> {
  saving.value = true
  try {
    const res = await api.adminArtifacts.reset()
    cfg.value = res.config
    ui.push('已恢复默认产物配置', 'ok')
  } catch (e) {
    ui.push((e as Error).message || '重置失败', 'err')
  } finally {
    saving.value = false
  }
}

function toggleChart(kind: 'bar' | 'pie' | 'timeline'): void {
  if (!cfg.value) return
  const set = new Set(cfg.value.chartTypes)
  if (set.has(kind)) {
    if (set.size > 1) set.delete(kind)
  } else {
    set.add(kind)
  }
  cfg.value.chartTypes = Array.from(set)
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="aa-wrap">
    <div class="aa-head">
      <div>
        <b>文稿分析配置</b>
        <span class="aa-sub">控制分析模块开关、图表展示与随文注释密度（保存即生效）</span>
      </div>
      <div class="aa-acts">
        <span v-if="cfg?.fingerprint" class="aa-fp">指纹 {{ cfg.fingerprint }}</span>
        <button class="btn sm" :disabled="saving" @click="reset">恢复默认</button>
        <button class="btn sm primary" :disabled="saving || !cfg" @click="save">
          {{ saving ? '保存中…' : '保存配置' }}
        </button>
        <button class="btn sm" @click="emit('close')">关闭</button>
      </div>
    </div>

    <div v-if="loading" class="aa-loading">正在读取配置…</div>

    <div v-else-if="cfg" class="aa-grid">
      <div class="aa-sec">
        <div class="aa-sec-title">启用产物模块</div>
        <div class="aa-toggles">
          <label v-for="(_, key) in cfg.enabled" :key="key" class="aa-chk">
            <input v-model="cfg.enabled[key]" type="checkbox" />
            <span>{{ labels[key] || key }}</span>
          </label>
        </div>
      </div>

      <div class="aa-sec">
        <div class="aa-sec-title">生成策略与图表</div>
        <div class="aa-row">
          <span>解析模式</span>
          <select v-model="cfg.mode" class="aa-sel">
            <option value="auto">智能混合（自动结合规则与语义分析）</option>
            <option value="rule">快速规则（本地即时解析）</option>
            <option value="llm">深度语义分析</option>
          </select>
        </div>

        <div class="aa-row">
          <span>允许图表类型</span>
          <div class="aa-charts">
            <label class="aa-chk">
              <input
                type="checkbox"
                :checked="cfg.chartTypes.includes('bar')"
                @change="toggleChart('bar')"
              />
              <span>指标柱状图</span>
            </label>
            <label class="aa-chk">
              <input
                type="checkbox"
                :checked="cfg.chartTypes.includes('pie')"
                @change="toggleChart('pie')"
              />
              <span>责任占比饼图</span>
            </label>
            <label class="aa-chk">
              <input
                type="checkbox"
                :checked="cfg.chartTypes.includes('timeline')"
                @change="toggleChart('timeline')"
              />
              <span>时间分布图</span>
            </label>
          </div>
        </div>
      </div>

      <div class="aa-sec">
        <div class="aa-sec-title">数量与注释密度限制</div>
        <div class="aa-limits">
          <label class="aa-num">
            <span>单页随文注释上限</span>
            <input v-model.number="cfg.limits.maxTermsPerPage" type="number" min="0" max="8" />
          </label>
          <label class="aa-num">
            <span>全篇随文注释上限</span>
            <input v-model.number="cfg.limits.maxTermsTotal" type="number" min="0" max="30" />
          </label>
          <label class="aa-num">
            <span>督办任务上限</span>
            <input v-model.number="cfg.limits.maxTasks" type="number" min="1" max="30" />
          </label>
          <label class="aa-num">
            <span>数据指标上限</span>
            <input v-model.number="cfg.limits.maxNumbers" type="number" min="1" max="30" />
          </label>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.aa-wrap {
  margin: 0 14px 12px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow);
}
.aa-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--line);
}
.aa-head b {
  font-size: 13px;
  color: var(--txt);
  margin-right: 10px;
}
.aa-sub {
  font-size: 11px;
  color: var(--sub);
}
.aa-acts {
  display: flex;
  align-items: center;
  gap: 8px;
}
.aa-fp {
  font-family: ui-monospace, monospace;
  font-size: 11px;
  color: var(--muted);
}
.aa-loading {
  padding: 16px 0;
  font-size: 12px;
  color: var(--sub);
}
.aa-grid {
  display: grid;
  grid-template-columns: 1.2fr 1fr 1fr;
  gap: 14px;
  padding-top: 10px;
}
.aa-sec-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--sub);
  margin-bottom: 8px;
}
.aa-toggles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px 8px;
}
.aa-chk {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--txt);
  cursor: pointer;
}
.aa-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--sub);
}
.aa-sel {
  height: 28px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--sunken);
  color: var(--txt);
  padding: 0 8px;
  font-size: 12px;
}
.aa-charts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.aa-limits {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.aa-num {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--sub);
}
.aa-num input {
  height: 26px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--sunken);
  color: var(--txt);
  padding: 0 8px;
  font-size: 12px;
}
@media (max-width: 1100px) {
  .aa-grid {
    grid-template-columns: 1fr;
  }
}
</style>
