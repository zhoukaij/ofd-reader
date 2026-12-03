import { describe, expect, it } from 'vitest'
import { shortcutBlocked } from '../src/lib/keys'

/** 造一个"看起来像元素"的对象：这个判断只读 nodeType/tagName/isContentEditable */
const el = (tagName: string, extra: Record<string, unknown> = {}) =>
  ({ nodeType: 1, tagName, isContentEditable: false, ...extra }) as unknown as EventTarget

describe('焦点在控件上时，全局快捷键让路', () => {
  it('输入框 / 文本域 / 下拉 / 按钮都让路', () => {
    for (const tag of ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']) {
      expect(shortcutBlocked(el(tag)), tag).toBe(true)
    }
  })

  it('大小写不影响判断（不同浏览器给的 tagName 可能不同）', () => {
    expect(shortcutBlocked(el('input'))).toBe(true)
  })

  it('contenteditable 里打字也让路', () => {
    expect(shortcutBlocked(el('DIV', { isContentEditable: true }))).toBe(true)
  })

  it('文字节点取父元素判断（选区里的光标常在文本节点上）', () => {
    const wrap = { nodeType: 3, parentElement: el('TEXTAREA') } as unknown as EventTarget
    expect(shortcutBlocked(wrap)).toBe(true)
  })

  it('正文、纸面、空目标照常触发快捷键', () => {
    for (const t of [el('BODY'), el('DIV'), el('SPAN', { isContentEditable: false }), null]) {
      expect(shortcutBlocked(t)).toBe(false)
    }
  })
})
/* 样式一致性、按钮删除、四个键盘入口是否都挂上了——这些是"源码层面"的断言，
   放在 tests/ui_check.py 里做：vitest 拿不到 CSS 源码（CSS 导入被处理成空串）。 */
