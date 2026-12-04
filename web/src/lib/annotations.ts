/**
 * 手动批注的数据形状与锚定规则（纯函数，不碰 DOM、不碰存储）。
 *
 * 为什么单独一层：
 * 1. 批注要能跨刷新活下来，落盘的是"段落号 + 段内偏移 + 原文"这份坐标，
 *    不是 DOM 节点 —— 页面重排、换页、进阅读器都会重建字形节点；
 * 2. 锚定必须有兜底：同一段正文改了几个字，偏移就全偏了。所以先按 start 校验，
 *    对不上就退回"在段里找这句话"，再找不到就当作失效（保留在存储里，不展示）。
 * 3. 这批规则要能在 node 里单测（`web/tests/anno.spec.ts`），不许依赖浏览器。
 */
import { blockText, type GongwenBlock } from '@/lib/gongwen'

/** 手动批注的类别。与正则派生的「时限 / 主体」共用一套展示语言。 */
export type AnnoKind = 'deadline' | 'owner' | 'risk' | 'note'

export const ANNO_KINDS: readonly { kind: AnnoKind; label: string; tip: string }[] = [
  { kind: 'deadline', label: '时限', tip: '截止日期、办理周期' },
  { kind: 'owner', label: '主体', tip: '负责单位、责任部门' },
  { kind: 'risk', label: '风险', tip: '禁止性要求、追责红线' },
  { kind: 'note', label: '备注', tip: '自己的话，不对原文做判断' },
]

export function annoLabel(kind: AnnoKind): string {
  return ANNO_KINDS.find((k) => k.kind === kind)?.label ?? '备注'
}

export function isAnnoKind(v: unknown): v is AnnoKind {
  return ANNO_KINDS.some((k) => k.kind === v)
}

export interface Annotation {
  id: string
  /** 文档指纹：换一份正文时，旧批注不能串到新文档上 */
  doc: string
  /** 段落号（与 store.blocks 的下标一致） */
  p: number
  /** 段内字符偏移（含首字）；只作定位提示，失效时按 quote 反查 */
  start: number
  /** 选中长度（字符数） */
  len: number
  /** 选中的原文。这是唯一能证明"这条批注指向哪句话"的东西 */
  quote: string
  kind: AnnoKind
  /** 用户写的话，可空 */
  text: string
  createdAt: number
}

export interface SelectionAnchor {
  p: number
  start: number
  len: number
  quote: string
}

/**
 * 文档指纹。
 *
 * 取段数与开头若干段的文字（去掉空白）。不用全文：一篇公文几千字，
 * 每次比较都拼一遍没必要；开头几十字已足够区分"换了一份文件"。
 */
export function docSignature(blocks: readonly GongwenBlock[], head = 40): string {
  const text = blocks.slice(0, 6).map(blockText).join('').replace(/\s+/g, '')
  return `${blocks.length}:${text.slice(0, head)}`
}

/** 选区文字归一：跨行拖选会带换行与多余空白，存进去之前收成单空格 */
export function normalizeQuote(s: string): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * 在段落文本里找这条批注的位置。
 * 先认存下来的 start（同一份正文、同一版排版时一定对得上），
 * 再退回全文查找（段落被改写过，但这句话还在）。都找不到返回 -1。
 */
export function findQuote(text: string, anno: Pick<Annotation, 'start' | 'quote'>): number {
  const q = anno.quote
  if (!q) return -1
  const s = typeof anno.start === 'number' ? anno.start : -1
  if (s >= 0 && text.slice(s, s + q.length) === q) return s
  return text.indexOf(q)
}

/** 这条批注是否还落在正文里（换文档 / 原文被改写后为 false） */
export function isLive(text: string, anno: Pick<Annotation, 'start' | 'quote'>): boolean {
  return findQuote(text, anno) >= 0
}

/** 新建一条批注（id 由时间 + 随机后缀组成，不需全局计数器） */
export function makeAnnotation(
  input: SelectionAnchor & { doc: string; kind: AnnoKind; text?: string },
  now = Date.now(),
): Annotation {
  const quote = normalizeQuote(input.quote)
  return {
    id: 'a' + now.toString(36) + Math.random().toString(36).slice(2, 7),
    doc: input.doc,
    p: input.p,
    start: input.start,
    len: quote.length,
    quote,
    kind: input.kind,
    text: String(input.text ?? '').trim(),
    createdAt: now,
  }
}

/** 卡片上的一行：有手写内容就显示手写，没有就显示原文（原文已在纸上标出） */
export function annoValue(a: Pick<Annotation, 'text' | 'quote'>, max = 26): string {
  const v = String(a.text || '').trim() || `「${a.quote}」`
  return v.length > max ? v.slice(0, max) + '…' : v
}
