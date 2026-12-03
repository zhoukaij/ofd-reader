/**
 * 文段聚光（阅读器 hover）的几何计算。
 *
 * 一个"文段"在纸面上会拆成多个 seg（跨行、跨段），旧实现把每个 seg 各自加背景，
 * 结果每行都长出一条左边框，看起来像一堆来路不明的竖线。
 * 正确做法是：把同一文段的所有 seg 合并成一个包围盒，只画一块聚光。
 * 这段计算抽成纯函数，因为它出过错、而且很难靠肉眼验证。
 */

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface Pad {
  x: number
  y: number
}

export const DEFAULT_PAD: Pad = { x: 8, y: 5 }

/** 合并多个矩形为一个包围盒；空输入返回 null（调用方据此不显示聚光） */
export function unionBox(rects: readonly Rect[], pad: Pad = DEFAULT_PAD): Box | null {
  if (!rects.length) return null
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity

  for (const r of rects) {
    // 宽高为 0 的 seg（空白字符）不参与，否则会把包围盒拉宽到毫无意义
    if (r.width <= 0 || r.height <= 0) continue
    left = Math.min(left, r.left)
    top = Math.min(top, r.top)
    right = Math.max(right, r.left + r.width)
    bottom = Math.max(bottom, r.top + r.height)
  }

  if (!Number.isFinite(left) || !Number.isFinite(top)) return null

  return {
    left: left - pad.x,
    top: top - pad.y,
    width: right - left + pad.x * 2,
    height: bottom - top + pad.y * 2,
  }
}

/** 两个包围盒是否相交（拉框选中用） */
export function intersects(a: Box, b: Box): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height
}
