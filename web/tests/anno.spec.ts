import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  annoLabel,
  annoValue,
  docSignature,
  findQuote,
  isLive,
  makeAnnotation,
  normalizeQuote,
} from '../src/lib/annotations'
import { useAnnoStore } from '../src/stores/anno'

/** node 环境没有 localStorage：给一个够用的内存实现，验证"存进去 / 读回来"这条链 */
function fakeStorage(): void {
  const bag = new Map<string, string>()
  ;(globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => (bag.has(k) ? bag.get(k)! : null),
    setItem: (k: string, v: string) => void bag.set(k, v),
    removeItem: (k: string) => void bag.delete(k),
    clear: () => bag.clear(),
    key: (i: number) => [...bag.keys()][i] ?? null,
    get length() {
      return bag.size
    },
  } as Storage
}

const blocks = (...ts: string[]) => ts.map((t) => ({ k: 'body' as const, t }))

describe('批注锚定', () => {
  it('文档指纹：同一份正文稳定，改一个字就变', () => {
    const a = docSignature(blocks('关于开展隐患排查的通知', '一、总体目标', '正文。'))
    const b = docSignature(blocks('关于开展隐患排查的通知', '一、总体目标', '正文。'))
    const c = docSignature(blocks('关于开展隐患排查的通知', '一、总体目标', '正文！'))
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(docSignature(blocks('短'))).toMatch(/^1:/)
  })

  it('先认偏移，偏移对不上就退回找原文', () => {
    const text = '各单位于6月20日前报送联络员。'
    expect(findQuote(text, { start: 4, quote: '6月20日前' })).toBe(4)
    // 前面加了两句，偏移偏了，但这句话还在
    const shifted = '经研究，现通知如下：' + text
    expect(findQuote(shifted, { start: 4, quote: '6月20日前' })).toBe(findQuote(shifted, { start: -1, quote: '6月20日前' }))
  })

  it('原文里找不到这句话就是失效（不猜位置）', () => {
    expect(findQuote('各单位于6月20日前报送。', { start: 0, quote: '9月30日前' })).toBe(-1)
    expect(isLive('各单位于6月20日前报送。', { start: 0, quote: '9月30日前' })).toBe(false)
    expect(isLive('各单位于6月20日前报送。', { start: 4, quote: '6月20日前' })).toBe(true)
  })

  it('选区文字归一：跨行拖选带进来的换行收成单空格', () => {
    expect(normalizeQuote(' 6月20日\n前 报送 ')).toBe('6月20日 前 报送')
  })

  it('卡片文案：有手写内容显示手写，否则显示被选原文', () => {
    expect(annoValue({ text: '这里要盯住', quote: '6月20日前' })).toBe('这里要盯住')
    expect(annoValue({ text: '', quote: '6月20日前' })).toBe('「6月20日前」')
    expect(annoValue({ text: '一二三四五六七八九十', quote: 'x' }, 5)).toBe('一二三四五…')
  })

  it('类别名固定（卡片与工具条共用一套措辞）', () => {
    expect(annoLabel('deadline')).toBe('时限')
    expect(annoLabel('risk')).toBe('风险')
  })

  it('新建：id 不重复、len 跟着 quote 走', () => {
    const a = makeAnnotation({ doc: '1:x', p: 3, start: 2, len: 99, quote: ' 6月20日前 ', kind: 'deadline', text: ' 盯 ' }, 1000)
    const b = makeAnnotation({ doc: '1:x', p: 3, start: 2, len: 99, quote: ' 6月20日前 ', kind: 'deadline' }, 1000)
    expect(a.id).not.toBe(b.id)
    expect(a.len).toBe('6月20日前'.length)
    expect(a.text).toBe('盯')
  })
})

describe('批注仓：增删 / 去重 / 换文档 / 持久化', () => {
  beforeEach(() => {
    fakeStorage()
    setActivePinia(createPinia())
  })

  const bind = (store: ReturnType<typeof useAnnoStore>) => store.bind(blocks('关于开展隐患排查的通知', '各单位于6月20日前报送。'))

  it('加一条就能读到，并落进当前文档', () => {
    const store = useAnnoStore()
    bind(store)
    const made = store.add({ p: 1, start: 4, len: 7, quote: '6月20日前', kind: 'deadline', text: '盯住' })
    expect(made).not.toBeNull()
    expect(store.list).toHaveLength(1)
    expect(store.list[0]).toMatchObject({ p: 1, kind: 'deadline', text: '盯住', doc: store.sig })
  })

  it('同段同位置同类别再存一次是改写，不是堆两条', () => {
    const store = useAnnoStore()
    bind(store)
    store.add({ p: 1, start: 4, len: 7, quote: '6月20日前', kind: 'deadline', text: '一' })
    store.add({ p: 1, start: 4, len: 7, quote: '6月20日前', kind: 'deadline', text: '二' })
    expect(store.list).toHaveLength(1)
    expect(store.list[0].text).toBe('二')
  })

  it('同一处可以既是时限又是风险（读法本来就多重）', () => {
    const store = useAnnoStore()
    bind(store)
    store.add({ p: 1, start: 4, len: 7, quote: '6月20日前', kind: 'deadline' })
    store.add({ p: 1, start: 4, len: 7, quote: '6月20日前', kind: 'risk', text: '逾期要问责' })
    expect(store.list).toHaveLength(2)
  })

  it('删除只删那一条', () => {
    const store = useAnnoStore()
    bind(store)
    const a = store.add({ p: 1, start: 4, len: 7, quote: '6月20日前', kind: 'deadline' })!
    store.add({ p: 1, start: 0, len: 3, quote: '各单位', kind: 'owner' })
    store.remove(a.id)
    expect(store.list.map((x) => x.kind)).toEqual(['owner'])
  })

  it('换一份正文就换一组批注，旧的不串到新文档上', () => {
    const store = useAnnoStore()
    bind(store)
    store.add({ p: 1, start: 4, len: 7, quote: '6月20日前', kind: 'deadline' })
    store.bind(blocks('另一份文件', '完全不同的正文。'))
    expect(store.list).toHaveLength(0)
    store.bind(blocks('关于开展隐患排查的通知', '各单位于6月20日前报送。'))
    expect(store.list).toHaveLength(1)
  })

  it('刷新后还在（重新建仓从 localStorage 读回）', () => {
    const first = useAnnoStore()
    bind(first)
    first.add({ p: 1, start: 4, len: 7, quote: '6月20日前', kind: 'deadline', text: '盯住' })

    // 模拟刷新：新的 pinia、新的 store 实例，只有 localStorage 留着
    setActivePinia(createPinia())
    const second = useAnnoStore()
    second.bind(blocks('关于开展隐患排查的通知', '各单位于6月20日前报送。'))
    expect(second.list).toHaveLength(1)
    expect(second.list[0].text).toBe('盯住')
  })

  it('坏数据不炸：存储里不是 JSON 就当没有', () => {
    localStorage.setItem('xiyue.anno.v1', '{ 不是 json')
    const store = useAnnoStore()
    bind(store)
    expect(store.list).toHaveLength(0)
  })

  it('没绑定文档时不写入（避免写进空指纹这一格）', () => {
    const store = useAnnoStore()
    expect(store.add({ p: 0, start: 0, len: 2, quote: '正文', kind: 'note' })).toBeNull()
  })
})
