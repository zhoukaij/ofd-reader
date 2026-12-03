import { defineStore } from 'pinia'
import { ref } from 'vue'

export type ToastKind = 'info' | 'ok' | 'err'

export interface Toast {
  id: number
  kind: ToastKind
  text: string
}

let seq = 0

/** 全局轻提示：视图只负责 push，呈现交给 ToastHost（单一渲染点，避免各页各写一套） */
export const useUi = defineStore('ui', () => {
  const toasts = ref<Toast[]>([])

  function push(text: string, kind: ToastKind = 'info', ttl = 3600): void {
    const id = ++seq
    toasts.value.push({ id, kind, text })
    setTimeout(() => dismiss(id), ttl)
  }

  function dismiss(id: number): void {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }

  return { toasts, push, dismiss }
})
