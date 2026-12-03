/**
 * 右栏「批阅 · 关键点」的收录规则。
 *
 * 这段规则原先埋在阅读器的 DOM 构建函数里，既不好测，也容易被后续改动悄悄破坏
 * （曾经把发文字号里的 4 号、页码里的 7 当成"关键数据"塞进右栏）。
 * 现在抽成纯函数：输入一页的段落与朱批，输出这一页该显示的卡片。
 */

/** 只收"带单位"的数字：30% / 500家 / 3000万元 / 2025年。
 *  允许数字与单位之间有空白（公文排版常见「共 12 项」），最后统一去掉。 */
export const NUMBER_RE = /\d[\d.,:：]*(?:\s*(?:%|万元|亿元|家|人|项|条|年))?/g
/** 必须含以下单位之一，才算关键点；裸数字一律不收 */
export const UNIT_RE = /%|万元|亿元|家|人|项|条|年/
/** 这些段落整段跳过：发文字号、页码、成文日期里的数字不是关键点 */
export const SKIP_KINDS: ReadonlySet<string> = new Set(['docno', 'page', 'date'])

export const MAX_PER_PAGE = 9
export const MAX_VALUE_LEN = 12
export const EXCERPT_LEN = 34

export interface NoteBlock {
  k: string
  t?: string
}

export interface NoteMark {
  page: number
  label: string
  block?: NoteBlock
}

export interface NoteItem {
  /** 该卡片跳回本页第几个段落 */
  blockIndex: number
  kind: 'mark' | 'num'
  /** 卡片主文字：朱批标签，或关键数字本身 */
  label: string
  /** 卡片次要文字：原文摘要 */
  excerpt: string
}

export interface PageNotesInput {
  blocks: readonly NoteBlock[]
  /** 本页的朱批（若有） */
  mark?: NoteMark | null
}

function excerpt(text: string): string {
  return String(text ?? '').slice(0, EXCERPT_LEN)
}

/** 计算一页的批注卡片（朱批在最前，随后是去重后的关键数字） */
export function notesForPage(page: PageNotesInput): NoteItem[] {
  const items: NoteItem[] = []

  if (page.mark) {
    const bi = page.mark.block ? page.blocks.indexOf(page.mark.block) : -1
    if (bi >= 0) {
      items.push({
        blockIndex: bi,
        kind: 'mark',
        label: page.mark.label,
        excerpt: excerpt(page.mark.block?.t ?? ''),
      })
    }
  }

  const seen = new Set<string>()
  page.blocks.forEach((b, bi) => {
    if (SKIP_KINDS.has(b.k)) return
    const text = String(b.t ?? '')
    // 每次使用前重置 lastIndex：正则带 g，复用会漏匹配（旧实现的隐式状态在这里被消除）
    NUMBER_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = NUMBER_RE.exec(text)) !== null) {
      const v = m[0].replace(/\s+/g, '')
      if (v.length > MAX_VALUE_LEN) continue
      if (!UNIT_RE.test(v)) continue
      if (seen.has(v)) continue
      seen.add(v)
      items.push({ blockIndex: bi, kind: 'num', label: v, excerpt: excerpt(text) })
    }
  })

  return items.slice(0, MAX_PER_PAGE)
}

/** 整稿批注：逐页计算，空页不返回（右栏只展示有内容的页） */
export function notesForDoc(pages: readonly PageNotesInput[], marks: readonly NoteMark[] = []): NoteItem[][] {
  return pages.map((p, i) => notesForPage({ blocks: p.blocks, mark: marks.find((m) => m.page === i) ?? null }))
}

/** 右栏计数（页标题不计入） */
export function countNotes(pages: readonly NoteItem[][]): number {
  return pages.reduce((n, items) => n + items.length, 0)
}
