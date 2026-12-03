<script setup lang="ts">
import { useUi } from '@/stores/ui'

const ui = useUi()
</script>

<template>
  <div class="toasts" aria-live="polite">
    <TransitionGroup name="t">
      <div v-for="t in ui.toasts" :key="t.id" class="tst" :class="t.kind" @click="ui.dismiss(t.id)">
        {{ t.text }}
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 200;
  pointer-events: none;
}
.tst {
  pointer-events: auto;
  cursor: pointer;
  max-width: 620px;
  padding: 9px 14px;
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.5;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow);
  color: var(--txt);
}
.tst.ok {
  border-color: rgba(95, 208, 192, 0.42);
  color: #b9f0e6;
}
.tst.err {
  border-color: rgba(217, 68, 60, 0.45);
  color: #ffb4ae;
}
.t-enter-active,
.t-leave-active {
  transition: 0.22s;
}
.t-enter-from,
.t-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
</style>
