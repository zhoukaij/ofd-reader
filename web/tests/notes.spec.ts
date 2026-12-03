import { describe, expect, it } from 'vitest'
import { countNotes, notesForDoc, notesForPage } from '../src/stage/model/notes'
import type { NoteBlock } from '../src/stage/model/notes'

const body = (t: string, k = 'body'): NoteBlock => ({ k, t })

describe('notesForPage', () => {
  it('只收带单位的关键数字', () => {
    const items = notesForPage({
      blocks: [body('到2025年底，全市建成500家服务站，覆盖率达到30%。'), body('完成投资3000万元。')],
    })
    expect(items.map((i) => i.label)).toEqual(['2025年', '500家', '30%', '3000万元'])
  })

  it('不收发文字号、页码、成文日期里的裸数字', () => {
    const items = notesForPage({
      blocks: [
        body('通政发〔2026〕4号', 'docno'),
        body('2026年12月31日', 'date'),
        body('— 7 —', 'page'),
        body('共 12 项任务'),
      ],
    })
    expect(items.map((i) => i.label)).toEqual(['12项'])
  })

  it('同一页重复数字只留一条', () => {
    const items = notesForPage({ blocks: [body('覆盖率30%，明年覆盖率30%。')] })
    expect(items).toHaveLength(1)
    expect(items[0].label).toBe('30%')
  })

  it('朱批排在最前，并带上所属段落下标', () => {
    const markBlock = body('对标先进地区，缺的是机制。')
    const items = notesForPage({
      blocks: [body('正文第一段。'), markBlock, body('覆盖率30%。')],
      mark: { page: 0, label: '对标', block: markBlock },
    })
    expect(items[0]).toMatchObject({ kind: 'mark', label: '对标', blockIndex: 1 })
    expect(items.some((i) => i.kind === 'num')).toBe(true)
  })

  it('朱批指向不在本页的段落时不产生卡片（不猜位置）', () => {
    const items = notesForPage({
      blocks: [body('正文。')],
      mark: { page: 0, label: '对标', block: body('别页的字') },
    })
    expect(items.some((i) => i.kind === 'mark')).toBe(false)
  })

  it('单页上限 9 条，避免右栏被数字淹没', () => {
    const blocks = Array.from({ length: 20 }, (_, i) => body(`第${i + 1}项完成${i + 1}项指标`))
    expect(notesForPage({ blocks }).length).toBe(9)
  })

  it('超长数字串（编号、时间戳）不当作关键点', () => {
    const items = notesForPage({ blocks: [body('单号 20261231093015 项')] })
    expect(items.map((i) => i.label)).not.toContain('20261231093015')
  })
})

describe('notesForDoc / countNotes', () => {
  it('空页不产出分组，计数与卡片总数一致', () => {
    const groups = notesForDoc([{ blocks: [body('没有数字的一段话。')] }, { blocks: [body('覆盖率30%。')] }])
    expect(groups[0]).toHaveLength(0)
    expect(groups[1]).toHaveLength(1)
    expect(countNotes(groups)).toBe(1)
  })
})
