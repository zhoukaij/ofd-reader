import { describe, expect, it } from 'vitest'
import { DEFAULT_PAD, intersects, unionBox } from '../src/stage/model/spot'

describe('unionBox', () => {
  it('跨行的多个 seg 合并成一个包围盒（不是每行一块）', () => {
    const box = unionBox([
      { left: 60, top: 100, width: 300, height: 18 },
      { left: 60, top: 120, width: 280, height: 18 },
      { left: 60, top: 140, width: 120, height: 18 },
    ])
    expect(box).toEqual({
      left: 60 - DEFAULT_PAD.x,
      top: 100 - DEFAULT_PAD.y,
      width: 300 + DEFAULT_PAD.x * 2,
      height: 58 + DEFAULT_PAD.y * 2,
    })
  })

  it('宽高为 0 的 seg 不参与，避免把聚光拉到页边', () => {
    const box = unionBox([
      { left: 100, top: 100, width: 120, height: 18 },
      { left: 0, top: 0, width: 0, height: 0 },
    ])
    expect(box?.left).toBe(100 - DEFAULT_PAD.x)
    expect(box?.width).toBe(120 + DEFAULT_PAD.x * 2)
  })

  it('空输入返回 null，调用方据此隐藏聚光', () => {
    expect(unionBox([])).toBeNull()
    expect(unionBox([{ left: 0, top: 0, width: 0, height: 0 }])).toBeNull()
  })

  it('自定义内边距生效', () => {
    const box = unionBox([{ left: 10, top: 10, width: 10, height: 10 }], { x: 0, y: 0 })
    expect(box).toEqual({ left: 10, top: 10, width: 10, height: 10 })
  })
})

describe('intersects', () => {
  it('相交即选中', () => {
    const a = { left: 0, top: 0, width: 100, height: 100 }
    expect(intersects(a, { left: 90, top: 90, width: 50, height: 50 })).toBe(true)
  })

  it('仅边缘接触不算相交（避免拉框时误选相邻元素）', () => {
    const a = { left: 0, top: 0, width: 100, height: 100 }
    expect(intersects(a, { left: 100, top: 0, width: 50, height: 50 })).toBe(false)
    expect(intersects(a, { left: 0, top: 100, width: 50, height: 50 })).toBe(false)
  })
})
