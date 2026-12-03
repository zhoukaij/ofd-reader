import { describe, expect, it } from 'vitest'
import {
  PAGE_W,
  breakTitle,
  charWidth,
  typesetDocument,
  wrapLine,
  type SrcBlock,
} from '@/stage/model/typeset'

/** 版心宽度：纸宽减去左右白边（28 / 26mm），与 typeset 内部取值一致 */
const BODY_W = PAGE_W - 28 - 26

const BLOCKS: SrcBlock[] = [
  { k: 'redhead', t: '临江市生态环境局文件' },
  { k: 'docno', l: '临环发〔2026〕27号', r: '' },
  { k: 'title', t: '关于开展全市饮用水水源地安全隐患大排查专项行动的通知' },
  { k: 'addr', t: '各县区环保分局、各供水单位、市直有关部门：' },
  { k: 'body', t: '为切实保障城乡居民饮用水安全，坚决防范水源地污染事件，经市政府同意，决定在全市范围内开展饮用水水源地安全隐患大排查专项行动。现将有关事项通知如下。' },
  { k: 'h2', t: '一、总体目标' },
  { k: 'body', t: '坚持源头管控、闭环整治、责任到人原则，2026年9月30日前完成全市17处集中式饮用水水源地隐患排查，重大隐患整改率必须达到100%，一般隐患整改率达到96%以上。' },
  { k: 'sign', t: '临江市生态环境局' },
  { k: 'date', t: '2026年8月12日' },
]

describe('typeset：文本排成舞台纸页', () => {
  it('空输入也给一页空纸', () => {
    const d = typesetDocument([])
    expect(d.pages).toHaveLength(1)
    expect(d.pages[0].segs).toHaveLength(0)
  })

  it('段落都落到纸面上，且每页宽高是 A4', () => {
    const d = typesetDocument(BLOCKS, '测试通知')
    expect(d.pages.length).toBeGreaterThanOrEqual(1)
    for (const p of d.pages) {
      expect(p.w).toBeCloseTo(PAGE_W, 2)
      expect(p.segs.length).toBe(p.lines.length)
    }
    const total = d.pages.reduce((n, p) => n + p.segs.length, 0)
    expect(total).toBeGreaterThanOrEqual(BLOCKS.length)
  })

  it('红头是红色、字号明显大于正文', () => {
    const d = typesetDocument(BLOCKS)
    const head = d.pages[0].segs[0]
    expect(head.color.toLowerCase()).toBe('#c8102e')
    const bodySeg = d.pages
      .flatMap((p) => p.segs)
      .find((s) => s.text.startsWith('为切实保障'))
    expect(bodySeg).toBeTruthy()
    expect(head.fs).toBeGreaterThan(bodySeg!.fs * 2)
  })

  it('每行不超出右白边（留 1 字容差给禁则标点）', () => {
    const d = typesetDocument(BLOCKS)
    const limit = PAGE_W - 26 + 6
    for (const p of d.pages) {
      for (const ln of p.lines) {
        expect(ln.x1).toBeLessThanOrEqual(limit)
      }
    }
  })

  it('页面上不留空行，且行基线逐行递增', () => {
    const d = typesetDocument(BLOCKS)
    for (const p of d.pages) {
      const bs = p.lines.map((l) => l.baseline)
      for (let i = 1; i < bs.length; i++) expect(bs[i]).toBeGreaterThan(bs[i - 1])
    }
  })

  it('每段能找回自己的 seg（供编排高亮）', () => {
    const d = typesetDocument(BLOCKS)
    expect(d.blocks?.length).toBe(BLOCKS.length)
    const ids = new Set(d.pages.flatMap((p) => p.segs.map((s) => s.id)))
    for (const b of d.blocks!) {
      expect(b.segIds.length).toBeGreaterThan(0)
      for (const id of b.segIds) expect(ids.has(id)).toBe(true)
    }
    // 段落序号与输入顺序一致
    expect(d.blocks!.map((b) => b.p)).toEqual(BLOCKS.map((_, i) => i))
  })

  it('长文会分页，且 seg id 全文档唯一', () => {
    const many: SrcBlock[] = []
    for (let i = 0; i < 30; i++) many.push({ k: 'body', t: '这是一段用于测试分页的正文内容，'.repeat(4) })
    const d = typesetDocument(many)
    expect(d.pages.length).toBeGreaterThan(1)
    const ids = d.pages.flatMap((p) => p.segs.map((s) => s.id))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('折行不让标点落到行首', () => {
    const text = '一二三四五六七八九十一二三四五六七八九十，接下来'
    const fs = 5.63
    const lines = wrapLine(text, fs, fs * 10)
    for (let i = 1; i < lines.length; i++) {
      expect('，。、；：'.includes(lines[i][0])).toBe(false)
    }
  })

  it('中文按一个字号宽、西文按半个估算', () => {
    expect(charWidth('中', 6)).toBe(6)
    expect(charWidth('a', 6)).toBeLessThan(6)
    expect(charWidth(' ', 6)).toBe(3)
  })

  it('seg 带上真实段落类型，舞台不再按字号猜红头', () => {
    const d = typesetDocument(BLOCKS)
    const kinds = d.pages[0].segs.map((s) => s.k)
    expect(kinds).toContain('redhead')
    expect(kinds).toContain('title')
    expect(d.blocks!.filter((b) => b.k === 'title')).toHaveLength(1)
    // 标题行不红、红头行才红
    const titleSeg = d.pages[0].segs.find((s) => s.k === 'title')!
    expect(titleSeg.color.toLowerCase()).not.toBe('#c8102e')
  })

  it('归一后的日期不会被折行拆开', () => {
    const fs = 5.63
    const lines = wrapLine(BLOCKS[6].t!, fs, BODY_W - fs * 2)
    const at = lines.findIndex((l) => l.includes('2026年'))
    expect(at).toBeGreaterThanOrEqual(0)
    expect(lines[at]).toContain('2026年9月30日')
  })

  it('全文没有一行以「30日」这类数字开头（跨行断词的典型症状）', () => {
    const d = typesetDocument(BLOCKS)
    for (const p of d.pages) {
      for (const ln of p.lines) {
        expect(ln.text).not.toMatch(/^[0-9]{1,2}(?=[年月日%])/)
      }
    }
  })
})

describe('breakTitle：公文标题按语义断行', () => {
  const FS = 7.747
  const LONG = '关于开展全市饮用水水源地安全隐患大排查专项行动的通知'

  it('超长标题断成两行，且落到「排查 / 专项」之间', () => {
    const lines = breakTitle(LONG, FS, BODY_W)
    expect(lines).toHaveLength(2)
    expect(lines[0].endsWith('排查')).toBe(true)
    expect(lines[1].startsWith('专项')).toBe(true)
    // 拼回去必须还是原文，一个字都不能丢
    expect(lines.join('')).toBe(LONG)
  })

  it('不把「安全隐患」劈到两行', () => {
    const [l1, l2] = breakTitle(LONG, FS, BODY_W)
    expect(l1.endsWith('安')).toBe(false)
    expect(l2.startsWith('全隐')).toBe(false)
  })

  it('两行长度相近，不留「的通知」这类孤尾', () => {
    const [l1, l2] = breakTitle(LONG, FS, BODY_W)
    expect(l2.length).toBeGreaterThanOrEqual(4)
    expect(Math.abs(l1.length - l2.length)).toBeLessThanOrEqual(12)
  })

  it('短标题不硬断', () => {
    expect(breakTitle('关于做好值班工作的通知', FS, BODY_W)).toHaveLength(1)
  })

  it('断行后每行都不超版心', () => {
    const lines = breakTitle('关于在全市范围内开展安全生产大检查大整治专项行动的紧急通知', FS, BODY_W)
    expect(lines).toHaveLength(2)
    for (const ln of lines) {
      const w = [...ln].reduce((n, c) => n + charWidth(c, FS), 0)
      expect(w).toBeLessThanOrEqual(BODY_W + 0.01)
    }
  })
})
