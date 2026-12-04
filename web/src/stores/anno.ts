/**
 * 手动批注的状态仓 —— 数据层 + 持久化。
 *
 * 与阅读批注（正则派生的时限 / 主体）分开存：
 * 那一层是"从原文算出来的事实"，随正文即时重算、只读；
 * 这一层是"人读到时留下的判断"，必须落盘、可增删，且换文档不许串。
 *
 * 落盘结构 `{ v:1, docs: { <文档指纹>: Annotation[] } }`：
 * 按文档分组，而不是一锅数组加 doc 字段 —— 换文档时只需要换一个 key，
 * 不会因为某次过滤写错就把别的文档的批注渲染出来。
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { GongwenBlock } from '@/lib/gongwen'
import {
  docSignature,
  makeAnnotation,
  normalizeQuote,
  type Annotation,
  type AnnoKind,
  type SelectionAnchor,
} from '@/lib/annotations'

const LS_KEY = 'xiyue.anno.v1'
/** 一份文档最多留多少条；超出丢最早的（批注是给自己看的，不归档） */
const MAX_PER_DOC = 200
/** 最多留多少份文档的批注；超出的按最近一次批注时间淘汰 */
const MAX_DOCS = 30

type Bag = Record<string, Annotation[]>

export interface AddInput extends SelectionAnchor {
  kind: AnnoKind
  text?: string
}

export const useAnnoStore = defineStore('anno', () => {
  /** 全部文档的批注，按指纹分组 */
  const docs = ref<Bag>({})
  /** 当前正文的指纹；未绑定前为空串 */
  const sig = ref('')
  /** 当前文档的批注（组件都读这个） */
  const list = computed<Annotation[]>(() => docs.value[sig.value] ?? [])

  let loaded = false

  function readStorage(): Bag {
    try {
      const raw = localStorage.getItem(LS_KEY)
      if (!raw) return {}
      const v = JSON.parse(raw) as { v?: number; docs?: Bag }
      if (!v || typeof v !== 'object' || !v.docs || typeof v.docs !== 'object') return {}
      const out: Bag = {}
      for (const [key, items] of Object.entries(v.docs)) {
        if (!Array.isArray(items)) continue
        out[key] = items.filter((a) => a && typeof a.id === 'string' && typeof a.quote === 'string')
      }
      return out
    } catch {
      /* 坏数据当没有：批注丢了不影响阅读，报错弹窗反而更糟 */
      return {}
    }
  }

  /** 读一次本地存储。可重复调用，只有第一次真正读盘。 */
  function load(): void {
    if (loaded) return
    loaded = true
    docs.value = readStorage()
  }

  /** 绑定当前正文：换文档时切 key，并保证这个 key 有数组可写 */
  function bind(blocks: readonly GongwenBlock[]): void {
    load()
    const next = docSignature(blocks)
    if (next === sig.value) return
    sig.value = next
    if (!docs.value[next]) docs.value = { ...docs.value, [next]: [] }
  }

  function persist(): void {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ v: 1, docs: docs.value }))
    } catch {
      /* 隐私模式禁写：内存里仍然可用，本次阅读不受影响 */
    }
  }

  /** 淘汰：单文档超上限丢最早的；文档数超上限按最近批注时间留新的 */
  function prune(bag: Bag): Bag {
    const out: Bag = {}
    for (const [key, items] of Object.entries(bag)) {
      out[key] = items.length > MAX_PER_DOC
        ? items.slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_PER_DOC)
        : items
    }
    const keys = Object.keys(out)
    if (keys.length <= MAX_DOCS) return out
    const keep = keys
      .sort((a, b) => (out[b][0]?.createdAt ?? 0) - (out[a][0]?.createdAt ?? 0))
      .slice(0, MAX_DOCS)
    const trimmed: Bag = {}
    for (const k of keep) trimmed[k] = out[k]
    return trimmed
  }

  /**
   * 新增一条批注。
   * 同一段、同一位置、同一类别视为"改写"（重复点保存不该堆两条），
   * 不同类别允许共存 —— 「这句既是时限也是风险」是正常读法。
   */
  function add(input: AddInput): Annotation | null {
    load()
    const key = sig.value
    if (!key) return null
    const quote = normalizeQuote(input.quote)
    if (!quote) return null
    const items = docs.value[key] ?? []
    const dup = items.find(
      (a) => a.p === input.p && a.start === input.start && a.kind === input.kind,
    )
    if (dup) {
      const next = items.map((a) => (a.id === dup.id
        ? { ...a, quote, len: quote.length, text: String(input.text ?? '').trim() }
        : a))
      docs.value = { ...docs.value, [key]: next }
      persist()
      return next.find((a) => a.id === dup.id) ?? null
    }
    const made = makeAnnotation({ ...input, quote, doc: key })
    docs.value = { ...docs.value, [key]: prune({ ...docs.value, [key]: [...items, made] })[key] }
    persist()
    return made
  }

  function remove(id: string): void {
    const key = sig.value
    const items = docs.value[key]
    if (!items?.length) return
    docs.value = { ...docs.value, [key]: items.filter((a) => a.id !== id) }
    persist()
  }

  function clearDoc(): void {
    const key = sig.value
    if (!key) return
    docs.value = { ...docs.value, [key]: [] }
    persist()
  }

  return { docs, sig, list, load, bind, add, remove, clearDoc }
})
