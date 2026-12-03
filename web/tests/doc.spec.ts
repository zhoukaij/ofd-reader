import { describe, expect, it } from 'vitest'
import { parseDoc, SAMPLE_DOC } from '../src/lib/doc'

describe('parseDoc', () => {
  it('工作台默认样例与舞台同源：红头 / 文号 / 标题 / 主送 / 章节 / 落款', () => {
    const blocks = parseDoc(SAMPLE_DOC)
    expect(blocks[0].k).toBe('redhead')
    expect(blocks[1].k).toBe('docno')
    expect(blocks[2].k).toBe('title')
    expect(blocks[3].k).toBe('addr')
    expect(blocks.filter((b) => b.k === 'h2')).toHaveLength(10)
    expect(blocks[blocks.length - 1].k).toBe('date')
    expect(blocks[blocks.length - 2].k).toBe('sign')
  })

  it('短文档首行仍按旧规则当标题', () => {
    const blocks = parseDoc('燃气排查通知\n主送：\n一、排查范围\n落款\n2026年11月28日')
    expect(blocks[0].k).toBe('title')
    expect(blocks[1].k).toBe('addr')
    expect(blocks.some((b) => b.k === 'h2')).toBe(true)
  })

  it('空行被丢弃，不产生空段', () => {
    const blocks = parseDoc('标题\n\n\n正文第一段\n正文第二段\n落款\n2026年11月28日')
    expect(blocks).toHaveLength(5)
    expect(blocks.every((b) => b.t.length > 0)).toBe(true)
  })

  it('括号序号识别为条款', () => {
    const blocks = parseDoc('标题\n主送：\n（一）第一项\n（二）第二项\n落款\n2026年1月1日')
    expect(blocks.filter((b) => b.k === 'item')).toHaveLength(2)
  })

  it('普通正文不被误判为章节', () => {
    const blocks = parseDoc('标题\n主送：\n这是一段普通正文，没有序号。\n落款\n2026年1月1日')
    expect(blocks[2].k).toBe('body')
  })
})
