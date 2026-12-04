import { describe, expect, it } from 'vitest'
import { DEFAULT_DOC_TEXT, normalizeDocText, parseGongwen } from '@/lib/gongwen'
import { typesetDocument } from '@/stage/model/typeset'

describe('normalizeDocText：中文排版归一', () => {
  it('汉字与数字之间的空格要吃掉（日期不再被拆行）', () => {
    expect(normalizeDocText('2026 年 9 月 30 日')).toBe('2026年9月30日')
    expect(normalizeDocText('2026 年 8 月 12 日')).toBe('2026年8月12日')
  })

  it('汉字与百分号、量词之间的空格同样吃掉', () => {
    expect(normalizeDocText('达到 100%，96% 以上')).toBe('达到100%，96%以上')
    expect(normalizeDocText('全市 17 处水源地')).toBe('全市17处水源地')
    expect(normalizeDocText('半径 5 公里')).toBe('半径5公里')
  })

  it('发文字号里的空格吃掉（与公文习惯一致）', () => {
    expect(normalizeDocText('临环发〔2026〕27 号')).toBe('临环发〔2026〕27号')
  })

  it('不碰纯西文的词间空格，也不把全角标点粘死', () => {
    expect(normalizeDocText('Vue 3 + TypeScript strict')).toBe('Vue 3 + TypeScript strict')
    expect(normalizeDocText('各县区环保分局、各供水单位、市直有关部门：')).toBe(
      '各县区环保分局、各供水单位、市直有关部门：',
    )
  })

  it('连续空格压成一个，空串安全', () => {
    expect(normalizeDocText('a    b')).toBe('a b')
    expect(normalizeDocText('')).toBe('')
    expect(normalizeDocText(undefined as unknown as string)).toBe('')
  })
})

describe('parseGongwen：切段 + 归一', () => {
  it('发文字号归一后仍被识别为 docno', () => {
    const bs = parseGongwen('临江市生态环境局文件\n临环发〔2026〕27 号\n关于开展大排查的通知')
    expect(bs[1].k).toBe('docno')
    expect(bs[1].l).toBe('临环发〔2026〕27号')
  })

  it('正文里的日期归一，不留半角空格', () => {
    const bs = parseGongwen('标题占位通知\n2026 年 9 月 30 日前完成排查。')
    expect(bs[1].t).toBe('2026年9月30日前完成排查。')
    expect(bs[1].t).not.toMatch(/\d\s+(?=[年月日%])/)
  })

  it('默认样例本身已是归一文（归一幂等），舞台与装置页读同一份干净文本', () => {
    expect(normalizeDocText(DEFAULT_DOC_TEXT)).toBe(DEFAULT_DOC_TEXT)
    // 幂等：再归一一次也不变，避免"每次载入都改一点"的漂移
    expect(normalizeDocText(normalizeDocText(DEFAULT_DOC_TEXT))).toBe(DEFAULT_DOC_TEXT)
  })

  it('默认样例切段稳定：红头 / 字号 / 标题 / 十章二十八条都在位', () => {
    const bs = parseGongwen(DEFAULT_DOC_TEXT)
    expect(bs[0].k).toBe('redhead')
    expect(bs[1].k).toBe('docno')
    expect(bs[2].k).toBe('title')
    // 样例扩充为十一章、三十三条（二/三/四/六/七/八/九各四条、十节五条），解析规则不变，断言只跟随样例段数
    expect(bs.filter((b) => b.k === 'h2').length).toBe(11)
    expect(bs.filter((b) => b.k === 'item').length).toBe(33)
    expect(bs[bs.length - 1].k).toBe('date')
  })

  it('默认样例排成六页，3D 舞台翻页有足够正文可读', () => {
    const doc = typesetDocument(parseGongwen(DEFAULT_DOC_TEXT), '示例')
    expect(doc.pages).toHaveLength(6)
    // 每页都得有字，不能靠空白页凑数
    expect(doc.pages.every((p) => p.segs.length > 10)).toBe(true)
  })
})
