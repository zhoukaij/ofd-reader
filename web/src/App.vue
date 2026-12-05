<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { api } from '@/api'
import { currentTheme, toggleTheme, type Theme } from '@/lib/theme'
import ToastHost from '@/components/ToastHost.vue'

const route = useRoute()
/** 演出页是沉浸式的，不套外壳；工作台等页面套顶栏 */
const chrome = computed(() => route.meta.chrome !== false)

const health = ref<'unknown' | 'ok' | 'bad'>('unknown')
const llmLabel = ref('')
const version = ref('')
const theme = ref<Theme>(currentTheme())
const flipTheme = () => { theme.value = toggleTheme() }

onMounted(async () => {
  try {
    const h = await api.health()
    health.value = h.ok ? 'ok' : 'bad'
    version.value = h.version ?? ''
    if (h.llm?.configured) {
      llmLabel.value = `${(h.llm.provider || 'llm').toUpperCase()} · ${h.llm.model || '已就绪'}`
    } else if (h.ok) {
      llmLabel.value = '离线规则模式'
    }
  } catch {
    health.value = 'bad'
  }
})
</script>

<template>
  <div class="shell" :class="{ bare: !chrome }">
    <header v-if="chrome" class="top">
      <RouterLink to="/" class="brand">
        <span class="logo">阅</span>
        <span class="bt">
          <b>OFD 阅读器</b>
          <i>公文沉浸式阅读</i>
        </span>
      </RouterLink>

      <nav class="nav">
        <RouterLink to="/" class="tab">演出</RouterLink>
        <RouterLink to="/?read=1" class="tab">阅读</RouterLink>
        <RouterLink to="/console" class="tab">工作台</RouterLink>
      </nav>

      <div class="right">
        <button class="theme" :title="theme === 'dark' ? '切换到日间' : '切换到夜间'" @click="flipTheme">
          {{ theme === 'dark' ? '☀' : '☾' }}
        </button>
        <span class="status" :class="health">
          <i class="dot"></i>
          {{ health === 'ok' ? (llmLabel || '后台已连接') : health === 'bad' ? '后台未连接' : '连接中' }}
        </span>
        <span v-if="version" class="ver">{{ version }}</span>
      </div>
    </header>

    <main class="view">
      <RouterView v-slot="{ Component }">
        <KeepAlive include="StageView">
          <component :is="Component" />
        </KeepAlive>
      </RouterView>
    </main>

    <!-- 装置页自带顶栏与底部控制条，这个返回胶囊只在 3D 演出里出现，避免压住播放条 -->
    <RouterLink
      v-if="!chrome && route.name === 'stage'"
      to="/console"
      class="backchip"
      title="回到编排工作台"
    >
      ← 工作台
    </RouterLink>

    <ToastHost />
  </div>
</template>

<style scoped>
.shell {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.top {
  flex: 0 0 auto;
  height: 48px;
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 0 16px;
  border-bottom: 1px solid var(--line);
  background: var(--bar);
  position: relative;
  z-index: 20;
}

.brand {
  display: flex;
  align-items: center;
  gap: 9px;
}
.logo {
  width: 27px;
  height: 27px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 14px;
  color: #1a1408;
  background: linear-gradient(150deg, #f0c878, #d5a044);
  box-shadow: 0 4px 16px rgba(229, 180, 92, 0.28);
}
.bt b {
  display: block;
  font-size: 13px;
  letter-spacing: 0.12em;
  font-weight: 600;
}
.bt i {
  display: block;
  margin-top: 1px;
  font-style: normal;
  font-size: 9px;
  letter-spacing: 0.1em;
  color: var(--muted);
}

.nav {
  display: flex;
  gap: 2px;
}
.tab {
  padding: 6px 11px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--muted);
  transition: 0.15s;
}
.tab:hover {
  color: var(--sub);
  background: var(--raise-2);
}
.tab.router-link-active {
  color: var(--gold);
  background: var(--gold-soft);
}

.right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 12px;
}
/* 日间/夜间：图标按钮，不写文字，省顶栏位置 */
.theme {
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: var(--raise-1);
  color: var(--sub);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  display: grid;
  place-items: center;
  transition: 0.16s;
}
.theme:hover {
  color: var(--gold);
  border-color: var(--gold-line);
  background: var(--raise-2);
}
.status {
  display: flex;
  align-items: center;
  gap: 6px;
  font: 10.5px/1 var(--mono);
  color: var(--muted);
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dim);
}
.status.ok .dot {
  background: var(--teal);
  box-shadow: 0 0 8px var(--teal);
}
.status.bad .dot {
  background: var(--red);
  box-shadow: 0 0 8px var(--red);
}
.ver {
  font: 10px/1 var(--mono);
  color: var(--dim);
}

.view {
  flex: 1;
  min-height: 0;
  position: relative;
}
.bare .view {
  height: 100%;
}

.backchip {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 60;
  padding: 7px 12px;
  border-radius: 999px;
  border: 1px solid var(--line2);
  background: var(--bar);
  backdrop-filter: blur(8px);
  color: var(--sub);
  font-size: 11.5px;
  opacity: 0.42;
  transition: 0.2s;
}
.backchip:hover {
  opacity: 1;
  color: var(--gold);
  border-color: rgba(229, 180, 92, 0.45);
}
</style>
