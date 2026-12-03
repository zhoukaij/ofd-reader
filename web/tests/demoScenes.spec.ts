import { describe, expect, it } from 'vitest'
import { DEFAULT_DOC_TEXT, parseGongwen, blockText } from '@/lib/gongwen'
import { DEMO_SCENES } from '@/lib/demoScenes'
import { EFFECT_MAP } from '@/lib/effects'

describe('内置演示剧本', () => {
  const blocks = parseGongwen(DEFAULT_DOC_TEXT)

  it('每一幕都落在真实段落上，且不冒充用户编排结果', () => {
    expect(DEMO_SCENES.length).toBeGreaterThanOrEqual(12)
    for (const s of DEMO_SCENES) {
      expect(s._demo).toBe(true)
      expect(s.p).toBeGreaterThanOrEqual(0)
      expect(s.p).toBeLessThan(blocks.length)
      expect(s.skill).toBeTruthy()
      // text 必须是原文里的句子，不能拿编造内容糊在纸上
      expect(blockText(blocks[s.p])).toContain(s.text.slice(0, 10))
    }
  })

  it('每一幕用的效果都在特效目录里（不允许出现选不到的魔法效果）', () => {
    for (const s of DEMO_SCENES) {
      expect(EFFECT_MAP[s.skill], `${s.id} 用了目录外的效果 ${s.skill}`).toBeTruthy()
    }
  })

  it('覆盖五个页段：开头、目标、任务、调度、落款都有幕', () => {
    const ps = DEMO_SCENES.map((s) => s.p)
    expect(ps.some((p) => p <= 4)).toBe(true)
    expect(ps.some((p) => p >= 5 && p <= 17)).toBe(true)
    expect(ps.some((p) => p >= 18 && p <= 28)).toBe(true)
    expect(ps.some((p) => p >= 29 && p <= 43)).toBe(true)
    expect(ps.some((p) => p >= 44)).toBe(true)
  })
})
