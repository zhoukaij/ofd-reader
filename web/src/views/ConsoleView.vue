<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useSession } from '@/stores/session'
import DocLauncher from '@/components/console/DocLauncher.vue'
import ArtifactsAdmin from '@/components/console/ArtifactsAdmin.vue'
import StepList from '@/components/console/StepList.vue'
import ArtifactPanel from '@/components/console/ArtifactPanel.vue'
import RevisionPanel from '@/components/console/RevisionPanel.vue'

/**
 * 编排工作台：文档入口 + 步骤/流程 + 产物 + 修订。
 * 数据只有一份（session store），三个面板共享同一次任务现场，
 * 不会出现旧版那种「左栏已更新、右栏还是上一轮」的状态分裂。
 */
defineOptions({ name: 'ConsoleView' })

const s = useSession()
const showArtifactsAdmin = ref(false)
onMounted(() => {
  void s.boot()
})
</script>

<template>
  <div id="consoleRoot" class="console">
    <DocLauncher @toggle-artifacts-admin="showArtifactsAdmin = !showArtifactsAdmin" />
    <ArtifactsAdmin v-if="showArtifactsAdmin" @close="showArtifactsAdmin = false" />

    <div class="body">
      <StepList />
      <ArtifactPanel />
      <RevisionPanel />
    </div>

    <div v-if="s.busy" class="busybar"><i></i> 正在执行，模型这一步可能需要十几秒</div>
  </div>
</template>

<style scoped>
.console {
  height: 100%;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-height: 0;
  position: relative;
  background-image: radial-gradient(900px 620px at 10% -8%, rgba(229, 180, 92, 0.07), transparent 60%),
    radial-gradient(800px 600px at 100% 108%, rgba(95, 208, 192, 0.045), transparent 55%);
}
.body {
  display: grid;
  grid-template-columns: 254px minmax(0, 1fr) 344px;
  min-height: 0;
}
.busybar {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 13px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  font-size: 11px;
  color: var(--sub);
  box-shadow: var(--shadow);
  z-index: 30;
}
.busybar i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 2px solid rgba(229, 180, 92, 0.3);
  border-top-color: var(--gold);
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 1280px) {
  .body {
    grid-template-columns: 220px minmax(0, 1fr) 300px;
  }
}
</style>
