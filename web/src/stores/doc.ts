import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import { parseGongwen, DEFAULT_DOC_TEXT, blockText, type GongwenBlock } from '@/lib/gongwen'
import { DEMO_SCENES } from '@/lib/demoScenes'
import { typesetDocument, type StageDoc } from '@/stage/model/typeset'

/** 编排产物里一幕（字段来自后端 /api/analyze） */
export interface Scene {
  id?: string
  /** 对应的段落序号（装置页 BLOCKS 的下标） */
  p?: number
  tag?: string
  skill?: string
  target?: string
  text?: string
  why?: string
  dur?: number
  hold?: number
  [k: string]: unknown
}

const LS_KEY = 'xiyue.doc.v1'
/**
 * 内置示例的版本。正文扩页后，老浏览器里存着上一版示例，restore 会优先读它，
 * 于是"代码里已经是五页，界面上还是老样子"。这里记一个版本号，
 * 命中内置示例且版本落后时自动换到新正文（用户自己粘的文档不带版本，不会被覆盖）。
 */
const SAMPLE_VERSION = 2
const SAMPLE_HEADS = [
  '临江市生态环境局文件\n临环发〔2026〕27号',
  '重庆市城市管理局关于开展燃气安全隐患排查整治的通知',
]
function isBuiltinSample(text: string): boolean {
  return SAMPLE_HEADS.some((h) => text.startsWith(h))
}

/**
 * 正文换版时把旧剧本的段落下标搬到新正文上。
 * 幕里的 target / why 是原文里的句子，前后两版大部分段落完全相同；
 * 按段落文本找新下标，找不到的（如被改写的附则）退回原下标并夹到合法范围。
 * 这样扩容文档不会把用户刚跑完的 AI 编排结果丢掉。
 */
function remapScenes(oldRaw: string, list: Scene[]): Scene[] {
  const oldBlocks = parseGongwen(oldRaw)
  const newBlocks = parseGongwen(DEFAULT_DOC_TEXT)
  const last = Math.max(0, newBlocks.length - 1)
  return list.map((s) => {
    const i = typeof s.p === 'number' ? s.p : -1
    const oldText = i >= 0 && i < oldBlocks.length ? blockText(oldBlocks[i]) : ''
    let p = i >= 0 ? i : 0
    if (oldText) {
      const exact = newBlocks.findIndex((b) => blockText(b) === oldText)
      /* 段落被扩写时整句不再相等，但开头没变；用句首再找一次。
         找不到就留在原下标（正文前 29 段位置没动，不会指错）。 */
      const head = oldText.slice(0, 12)
      const byHead = head.length >= 8
        ? newBlocks.findIndex((b) => blockText(b).startsWith(head))
        : -1
      const hit = exact >= 0 ? exact : byHead
      if (hit >= 0) p = hit
    }
    return { ...s, p: Math.min(last, Math.max(0, p)) }
  })
}

/**
 * 当前文档 —— 装置页与舞台共用的唯一来源。
 *
 * 之前两边各读各的：装置页读用户粘贴的正文，舞台读静态 doc.json（另一份公文），
 * 所以从装置页点「3D 演出」看到的永远是另一份文档，像两个 demo 拼在一起。
 * 现在文档只存在这里：装置页载入正文时写入，舞台按它排版。
 *
 * 文本落 localStorage：刷新页面后装置页与舞台仍是同一份文档。
 */
export const useDocStore = defineStore('doc', () => {
  const text = ref('')
  const blocks = ref<GongwenBlock[]>([])
  const name = ref('')
  const scenes = ref<Scene[]>([])
  /**
   * 编排批次号：每次「新编排」+1。
   *
   * 不能用 scenes 的内容比较来判断"是否要重演" —— 同一份文档连着编两次，
   * 得到的幕很可能一模一样（同模型同规则），舞台就会继续演上一轮的位置，
   * 看起来像编排没生效。批次号是"人按了一次"的事实，不猜。
   */
  const sceneRev = ref(0)

  /** 排版结果（惰性生成；文本变化时失效） */
  const doc = shallowRef<StageDoc | null>(null)

  const hasDoc = computed(() => blocks.value.length > 0)

  /** 段落指纹：用来判断「这是不是同一份文档」，换文档时旧剧本必须作废 */
  let lastSig = ''

  function signature(bs: GongwenBlock[]): string {
    return bs.map((b) => blockText(b)).join('\u0001')
  }

  function reflow(): void {
    doc.value = blocks.value.length ? typesetDocument(blocks.value, name.value || '未命名文档') : null
  }

  /** 装置页载入正文后调用（blocks 用它自己切好的那份，保证序号一致） */
  function adopt(next: GongwenBlock[], title: string, raw?: string): void {
    const sig = signature(next)
    const same = sig === lastSig && lastSig !== ''
    blocks.value = next
    name.value = title || '未命名文档'
    if (raw != null) text.value = raw
    // 换了正文，上一份正文的剧本就失效了；同一份正文（含刷新恢复）保留剧本
    if (!same) scenes.value = []
    lastSig = sig
    reflow()
    persist()
  }

  /** 从纯文本载入（舞台直连时用；切段规则与装置页同一份） */
  function loadText(raw: string, title?: string): void {
    const bs = parseGongwen(raw)
    const t = title || bs.find((b) => b.k === 'title')?.t || bs[0]?.t || '未命名文档'
    adopt(bs, String(t), raw)
  }

  function setScenes(list: Scene[]): void {
    scenes.value = Array.isArray(list) ? list.slice() : []
    sceneRev.value++
    persist()
  }

  /**
   * 空剧本时补一份内置演示剧本。
   *
   * 这是演示产品：进来就该看到完整的剧本与演出，而不是空台等用户先编一次。
   * 示例幕带 `_demo` 标记，编排台会明说"这是示例"；点「开始编排」会清场，
   * 换成真实 AI 结果。用户自己编排过的剧本不会被它覆盖。
   */
  function loadDemoScenes(): void {
    if (scenes.value.length) return
    setScenes(DEMO_SCENES.map((s) => ({ ...s })))
  }

  function reset(): void {
    blocks.value = []
    scenes.value = []
    name.value = ''
    text.value = ''
    doc.value = null
    lastSig = ''
    persist()
  }

  function persist(): void {
    try {
      localStorage.setItem(
        LS_KEY,
        JSON.stringify({
          text: text.value,
          name: name.value,
          scenes: scenes.value,
          sampleVersion: isBuiltinSample(text.value) ? SAMPLE_VERSION : 0,
        }),
      )
    } catch {
      /* 隐私模式禁写时忽略：内存态仍可用 */
    }
  }

  /**
   * 启动时恢复上次文档与剧本；没有剧本就用内置演示剧本补上。
   *
   * 顺序：本地存过 → 用它（含上次剧本）；剧本为空 → 内置演示剧本；
   * 没存过 → 内置示例正文 + 内置演示剧本。
   * 演示剧本带 `_demo` 标记并在编排台明说是示例，不冒充用户编排结果。
   */
  function restore(): void {
    try {
      const raw = localStorage.getItem(LS_KEY)
      if (raw) {
        const v = JSON.parse(raw) as {
          text?: string; name?: string; scenes?: Scene[]; sampleVersion?: number
        }
        if (v.text && v.text.trim()) {
          // 内置示例换了正文：旧缓存必须让位，否则用户看到的还是上一版页数。
          // 但上一轮 AI 编排的幕要接回来——用户要的就是"默认打开上次的结果"。
          if (isBuiltinSample(v.text) && (v.sampleVersion ?? 1) < SAMPLE_VERSION) {
            const carried = Array.isArray(v.scenes) && v.scenes.length
              ? remapScenes(v.text, v.scenes)
              : []
            localStorage.removeItem(LS_KEY)
            lastSig = ''
            loadText(DEFAULT_DOC_TEXT)
            if (carried.length) setScenes(carried)
            else loadDemoScenes()
            return
          }
          loadText(v.text, v.name)
          // 同一份正文的剧本才有效（loadText → adopt 已按指纹决定是否清空）
          if (Array.isArray(v.scenes) && v.scenes.length) setScenes(v.scenes)
          else loadDemoScenes()
          return
        }
      }
    } catch {
      /* 坏数据当没有 */
    }
    loadText(DEFAULT_DOC_TEXT)
    loadDemoScenes()
  }

  return { text, blocks, name, scenes, sceneRev, doc, hasDoc, adopt, loadText, setScenes, loadDemoScenes, reset, restore }
})
